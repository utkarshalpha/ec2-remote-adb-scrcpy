import type { Command, ServerEvent } from "./protocol";

export type Connection = "connecting" | "open" | "closed" | "signed-out";

export function socketUrl(path: string): string {
  // Relative to the page, so it keeps whatever prefix the console is served under.
  const url = new URL(path, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

/**
 * /ws/events with reconnects. The server sends its full state as the first
 * message on every connection, so a reconnect (or a page reload) redraws
 * everything without the page keeping its own copy.
 */
export class EventsClient {
  private socket: WebSocket | null = null;
  private attempt = 0;
  private timer: number | undefined;
  private stopped = false;

  constructor(
    private readonly onEvent: (event: ServerEvent) => void,
    private readonly onConnection: (state: Connection) => void,
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.socket?.close();
  }

  send(command: Command): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(command));
    return true;
  }

  private open() {
    this.onConnection("connecting");
    const socket = new WebSocket(socketUrl("ws/events"));
    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      this.onConnection("open");
    };
    socket.onmessage = (message) => {
      if (typeof message.data !== "string") return;
      try {
        this.onEvent(JSON.parse(message.data) as ServerEvent);
      } catch {
        // A malformed message is not worth dropping the connection over.
      }
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      // A stopped client (React StrictMode mounts twice in development) must
      // not report "closed" over the replacement client's open socket.
      if (this.stopped) return;
      if (event.code === 4401) {
        this.onConnection("signed-out");
        return;
      }
      this.onConnection("closed");
      const delay = Math.min(15_000, 500 * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
      this.attempt += 1;
      this.timer = window.setTimeout(() => this.open(), delay);
    };
  }
}
