import { expect, test } from "bun:test";
import { socket } from "../../../nanocode/src/Client.ts";

test("socket sends commands and tracks event cursors", async () => {
  let received: unknown;
  const server = Bun.serve({
    port: 0,
    fetch(request, server) {
      const url = new URL(request.url);
      expect(url.pathname).toBe("/sessions/a%20b/socket");
      expect(url.searchParams.get("after")).toBe("3");
      expect(request.headers.get("sec-websocket-protocol")).toBe("bearer, secret");
      return server.upgrade(request, { headers: { "sec-websocket-protocol": "bearer" } })
        ? undefined
        : new Response(null, { status: 400 });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "event", event: { seq: 4 } }));
      },
      message(ws, message) {
        received = JSON.parse(String(message));
        ws.send(JSON.stringify({ type: "turn", request_id: "id", status: 200, body: {} }));
      },
    },
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const client = socket({
        url: server.url.href,
        session: "a b",
        token: "secret",
        after: 3,
        onFrame(frame) {
          if (frame.type === "event")
            client.turn({ request_id: "id", prompt: "hello", provider: "p", model: "m" });
          if (frame.type === "turn") {
            try {
              expect(client.cursor()).toBe(4);
              expect(received).toEqual({
                type: "turn",
                request_id: "id",
                prompt: "hello",
                provider: "p",
                model: "m",
              });
              client.close();
              resolve();
            } catch (error) {
              reject(error);
            }
          }
        },
      });
    });
  } finally {
    server.stop(true);
  }
});
