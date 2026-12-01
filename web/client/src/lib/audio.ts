// Opus from the device, decoded by the browser and played with a small
// jitter buffer. Browsers only start audio after a click, so the player is
// created muted and the page's sound button unmutes it.

const TARGET_LATENCY = 0.08; // seconds queued ahead of the play head
const MAX_LATENCY = 0.4; // beyond this, drop audio to catch up

export class OpusPlayer {
  private decoder: AudioDecoder | null = null;
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private nextTime = 0;
  private muted = true;

  static supported(): boolean {
    return typeof AudioDecoder !== "undefined" && typeof AudioContext !== "undefined";
  }

  configure(opusHead: Uint8Array) {
    if (!OpusPlayer.supported()) return;
    this.closeDecoder();
    const channels = opusHead.length > 9 ? opusHead[9] : 2;
    this.decoder = new AudioDecoder({
      output: (data) => this.play(data),
      error: () => this.closeDecoder(),
    });
    this.decoder.configure({
      codec: "opus",
      sampleRate: 48_000,
      numberOfChannels: channels || 2,
      description: opusHead,
    });
  }

  decode(pts: number, data: Uint8Array) {
    if (!this.decoder || this.decoder.state !== "configured") return;
    if (this.muted) return; // nothing to hear; skip the work
    this.decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: pts, data }));
  }

  /** Call from a click handler: that is what lets the browser start audio. */
  async setMuted(muted: boolean) {
    this.muted = muted;
    if (!muted) {
      if (!this.context) {
        this.context = new AudioContext({ sampleRate: 48_000, latencyHint: "interactive" });
        this.gain = this.context.createGain();
        this.gain.connect(this.context.destination);
      }
      await this.context.resume();
      this.nextTime = 0;
    } else {
      await this.context?.suspend();
    }
  }

  isMuted() {
    return this.muted;
  }

  private play(data: AudioData) {
    const context = this.context;
    if (!context || !this.gain || this.muted) {
      data.close();
      return;
    }
    const buffer = context.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
    for (let channel = 0; channel < data.numberOfChannels; channel++) {
      const samples = new Float32Array(data.numberOfFrames);
      data.copyTo(samples, { planeIndex: channel, format: "f32-planar" });
      buffer.copyToChannel(samples, channel);
    }
    data.close();
    const now = context.currentTime;
    if (this.nextTime < now) this.nextTime = now + TARGET_LATENCY;
    if (this.nextTime - now > MAX_LATENCY) return; // behind: drop this block
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.start(this.nextTime);
    this.nextTime += buffer.duration;
  }

  private closeDecoder() {
    if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    this.decoder = null;
  }

  close() {
    this.closeDecoder();
    void this.context?.close();
    this.context = null;
    this.gain = null;
  }
}
