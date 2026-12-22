import type { App } from "nanocode-ts/cloudflare";
import { active } from "./authority.ts";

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
  const upstream = response.webSocket;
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
  function close(code: number, reason?: string) {
    if (closed) return;
    closed = true;
    upstream?.close(code, reason);
    server.close(code, reason);
  }
  for (const socket of [upstream, server]) {
    // 1005 and 1006 report a close without a code and cannot be sent.
    socket.addEventListener("close", ({ code, reason }) =>
      code === 1005 || code === 1006 ? close(1000) : close(code, reason),
    );
    socket.addEventListener("error", () => close(1011));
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
      if (!(await valid())) return close(1008, "session access revoked");
      if (closed) return;
      for (const data of pending) server.send(data);
    } catch {
      close(1011);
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
