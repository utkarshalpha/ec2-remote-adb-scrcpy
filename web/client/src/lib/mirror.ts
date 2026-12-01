import { OpusPlayer } from "./audio";
import { socketUrl } from "./events";
import { concatBytes, FrameError, parseFrame } from "./frames";
import { codecStringFromConfig } from "./h264";
import type { ControlMessage } from "./protocol";
import type { MirrorCounters } from "./view";

// More frames than this waiting in the decoder means the browser is behind:
// drop until the next key frame rather than show old video late.
const MAX_DECODE_QUEUE = 12;

export interface MirrorCallbacks {
  onState(state: "starting" | "running" | "stopped" | "failed", detail?: string): void;
  onSize(width: number, height: number): void;
  onClipboard(text: string): void;
  onAudio(available: boolean): void;
}

export function webCodecsSupported(): boolean {
  return typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
}

/** One /ws/mirror connection: frames in, decoded onto ``canvas``; input out. */
export class MirrorClient {
  private socket: WebSocket | null = null;
  private decoder: VideoDecoder | null = null;
  private config: Uint8Array | null = null;
  private codec: string | null = null;
  private needKeyFrame = true;
  private context: CanvasRenderingContext2D | null;
  readonly audio = new OpusPlayer();
  /** Running totals for the stream readout; reset on every start. */
  readonly counters: MirrorCounters = { frames: 0, dropped: 0, bytes: 0 };
  width = 0;
  height = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: MirrorCallbacks,
  ) {
    this.context = canvas.getContext("2d", { alpha: false, desynchronized: true });
  }

  start() {
    this.stop();
    this.counters.frames = 0;
    this.counters.dropped = 0;
    this.counters.bytes = 0;
    this.callbacks.onState("starting");
    const socket = new WebSocket(socketUrl("/ws/mirror"));
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onmessage = (message) => {
      if (typeof message.data === "string") this.onText(message.data);
      else this.onBinary(message.data as ArrayBuffer);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.closeDecoder();
      this.callbacks.onState("stopped");
    };
  }

  stop() {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ t: "stop" }));
    }
    socket?.close();
    this.closeDecoder();
    this.config = null;
  }

  close() {
    this.stop();
    this.audio.close();
  }

  get running(): boolean {
    return this.socket !== null;
  }

  send(message: ControlMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private onText(text: string) {
    let message: { type?: string; state?: string; detail?: string; text?: string };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.type === "clipboard" && typeof message.text === "string") {
      this.callbacks.onClipboard(message.text);
    } else if (message.type === "audio") {
      this.callbacks.onAudio(message.state !== "unavailable");
    } else if (message.type === "mirror" && message.state === "failed") {
      this.callbacks.onState("failed", message.detail);
    }
  }

  private onBinary(buffer: ArrayBuffer) {
    let frame;
    try {
      frame = parseFrame(buffer);
    } catch (error) {
      if (error instanceof FrameError) return;
      throw error;
    }
    switch (frame.kind) {
      case "session":
        this.width = frame.width;
        this.height = frame.height;
        this.canvas.width = frame.width;
        this.canvas.height = frame.height;
        this.callbacks.onSize(frame.width, frame.height);
        break;
      case "video-config":
        this.configure(frame.data);
        break;
      case "video":
        this.decode(frame.key, frame.pts, frame.data);
        break;
      case "audio-config":
        this.audio.configure(frame.data);
        this.callbacks.onAudio(true);
        break;
      case "audio":
        this.audio.decode(frame.pts, frame.data);
        break;
    }
  }

  private configure(config: Uint8Array) {
    this.config = config.slice();
    const codec = codecStringFromConfig(config) ?? "avc1.42e01f";
    if (this.decoder && this.decoder.state === "configured" && codec === this.codec) {
      this.needKeyFrame = true;
      return;
    }
    this.closeDecoder();
    this.codec = codec;
    this.decoder = new VideoDecoder({
      output: (frame) => this.draw(frame),
      error: (error) => this.recover(error.message),
    });
    // No description: the packets stay in Annex B, as scrcpy sends them.
    this.decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: "no-preference" });
    this.needKeyFrame = true;
    if (!this.running) return;
    this.callbacks.onState("running");
  }

  private decode(key: boolean, pts: number, data: Uint8Array) {
    this.counters.bytes += data.length;
    const decoder = this.decoder;
    if (!decoder || decoder.state !== "configured") return;
    if (decoder.decodeQueueSize > MAX_DECODE_QUEUE && !key) {
      this.counters.dropped += 1;
      this.requestKeyFrame();
      return;
    }
    if (this.needKeyFrame && !key) {
      this.counters.dropped += 1;
      return;
    }
    const payload = key && this.config ? concatBytes(this.config, data) : data;
    try {
      decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: pts, data: payload }));
      if (key) this.needKeyFrame = false;
    } catch (error) {
      this.recover(error instanceof Error ? error.message : String(error));
    }
  }

  private requestKeyFrame() {
    if (this.needKeyFrame) return;
    this.needKeyFrame = true;
    this.send({ t: "reset_video" });
  }

  private recover(_reason: string) {
    // The decoder is unusable after an error: start again from the config the
    // server already sent and ask the device for a fresh key frame.
    const config = this.config;
    this.closeDecoder();
    if (config && this.running) {
      this.configure(config);
      this.needKeyFrame = false;
      this.requestKeyFrame();
    }
  }

  private draw(frame: VideoFrame) {
    const context = this.context;
    if (context) {
      if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
        this.canvas.width = frame.displayWidth;
        this.canvas.height = frame.displayHeight;
      }
      context.drawImage(frame, 0, 0);
      this.counters.frames += 1;
    }
    frame.close();
  }

  private closeDecoder() {
    if (this.decoder && this.decoder.state !== "closed") {
      try {
        this.decoder.close();
      } catch {
        // already closed by an error
      }
    }
    this.decoder = null;
    this.codec = null;
  }
}
