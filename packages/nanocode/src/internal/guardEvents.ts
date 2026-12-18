import type { RawWebSocket } from "alchemy/Workers/Workerd/WebSocket";
import type { App } from "nanocode-ts/cloudflare";
import { active } from "./authority.ts";

declare const WebSocketPair: new () => { 0: RawWebSocket; 1: RawWebSocket };

// The SDK checks grants on inbound socket commands, but publishes events
// to subscribers without consulting the authority again.
export function guardEvents(
  response: Response,
  principal: App.Principal,
  auth: App.PrivateBinding,
) {
  const valid = async () => {
    const allowed = await active(principal.account, principal.grant, { AUTH: auth });
    return allowed && (principal.expires_at == null || principal.expires_at > Date.now());
  };
  const upstream = (response as Response & { webSocket?: RawWebSocket }).webSocket;
  if (!upstream) {
    if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
      return response;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        async transform(chunk, controller) {
          if (await valid()) controller.enqueue(chunk);
          else controller.terminate();
        },
      }),
    );
    return new Response(body, response);
  }
  const { 0: client, 1: server } = new WebSocketPair();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    upstream?.close(1000);
    server.close(1000);
  }
  for (const socket of [upstream, server]) {
    socket.addEventListener("close", close);
    socket.addEventListener("error", close);
  }
  server.addEventListener("message", (event) => upstream.send(event.data));
  const pending: Array<string | ArrayBuffer> = [];
  let checking = false;
  upstream.addEventListener("message", async (event) => {
    if (closed) return;
    pending.push(event.data);
    if (checking) return;
    checking = true;
    try {
      if (!(await valid()) || closed) return close();
      for (const data of pending) server.send(data);
    } catch {
      close();
    } finally {
      pending.length = 0;
      checking = false;
    }
  });
  upstream.accept();
  server.accept();
  const init = { status: 101, headers: response.headers, webSocket: client };
  return new Response(null, init);
}
