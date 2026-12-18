import * as Transport from "nanocode-ts/cloudflare/transport";

/** The SDK transport supports streaming, resume, attachments, hands and subagents. */
export const create = Transport.create;
export type Options = Transport.create.Options;
export type Client = Transport.create.ReturnType;
export type Model = Transport.Model;

export type SocketFrame =
  | { type: "event"; event: { seq: number; [key: string]: unknown } }
  | { type: "live"; events: unknown[] }
  | { type: "turn" | "cancel"; request_id: string; status: number; body: unknown }
  | { type: "warm"; warmed: boolean }
  | { type: "error"; error: string };

export interface SocketOptions {
  url: string;
  session: string;
  token?: string;
  after?: number;
  live?: boolean;
  reconnect?: { attempts: number; delayMs: number };
  onFrame(frame: SocketFrame): void;
  onClose?(event: CloseEvent): void;
}

/** Opens the session's WebSocket. Commands are never replayed on reconnect. */
export function socket(options: SocketOptions) {
  let cursor = options.after ?? 0;
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("Invalid cursor");
  let connection: WebSocket;
  let closed = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    const url = new URL(options.url);
    if (url.username || url.password) throw new Error("Credentials are not allowed in the URL");
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new Error("Invalid URL protocol");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `${url.pathname.replace(/\/$/, "")}/sessions/${encodeURIComponent(options.session)}/socket`;
    url.search = "";
    url.hash = "";
    url.searchParams.set("after", String(cursor));
    if (options.live) url.searchParams.set("live", "1");
    connection = new WebSocket(url, options.token ? ["bearer", options.token] : undefined);
    connection.onmessage = (message) => {
      let frame: SocketFrame;
      try {
        frame = JSON.parse(message.data);
      } catch {
        return;
      }
      if (
        frame.type === "event" &&
        Number.isSafeInteger(frame.event?.seq) &&
        frame.event.seq > cursor
      )
        cursor = frame.event.seq;
      options.onFrame(frame);
    };
    connection.onclose = (event) => {
      if (!closed && attempts < (options.reconnect?.attempts ?? 0)) {
        attempts++;
        timer = setTimeout(connect, options.reconnect?.delayMs ?? 0);
      } else if (!closed) options.onClose?.(event);
    };
  };
  connect();
  const send = (frame: object) => {
    if (closed || connection.readyState !== WebSocket.OPEN) throw new Error("Socket is not open");
    connection.send(JSON.stringify(frame));
  };
  return {
    cursor: () => cursor,
    turn: (
      input: Model & {
        request_id: string;
        prompt: string;
        steer?: boolean;
        hand?: string;
        images?: unknown[];
      },
    ) => send({ ...input, type: "turn" }),
    cancel: (request_id: string) => send({ type: "cancel", request_id }),
    warm: () => send({ type: "warm" }),
    close: () => {
      closed = true;
      if (timer !== undefined) clearTimeout(timer);
      connection.close();
    },
  };
}
