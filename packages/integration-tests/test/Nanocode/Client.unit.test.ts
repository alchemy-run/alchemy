import { socket } from "@alchemy.run/nanocode/Client";
import { expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";

test.live(
  "socket resumes by cursor without resubmitting commands",
  () =>
    Effect.promise(async () => {
      const cursors: string[] = [];
      const events: number[] = [];
      let turns = 0;
      let received: unknown;
      const server = Bun.serve({
        port: 0,
        fetch(request, server) {
          const url = new URL(request.url);
          expect(url.pathname).toBe("/sessions/a%20b/socket");
          cursors.push(url.searchParams.get("after")!);
          expect(request.headers.get("sec-websocket-protocol")).toBe("bearer, secret");
          return server.upgrade(request, { headers: { "sec-websocket-protocol": "bearer" } })
            ? undefined
            : new Response(null, { status: 400 });
        },
        websocket: {
          open(ws) {
            ws.send(JSON.stringify({ type: "event", event: { seq: 4 } }));
            if (cursors.length > 1)
              ws.send(JSON.stringify({ type: "event", event: { seq: 3 + cursors.length } }));
            if (cursors.length === 2) ws.close();
          },
          message(ws, message) {
            turns++;
            received = JSON.parse(String(message));
            ws.close();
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
            reconnect: { attempts: 1, delayMs: 5 },
            onOpen() {
              client.turn({ request_id: "id", prompt: "hello", provider: "p", model: "m" });
            },
            onFrame(frame) {
              if (frame.type !== "event") return;
              events.push(frame.event.seq);
              if (frame.event.seq === 6) {
                try {
                  expect(client.cursor()).toBe(6);
                  expect(cursors).toEqual(["3", "4", "5"]);
                  expect(events).toEqual([4, 5, 6]);
                  expect(turns).toBe(1);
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
    }),
  { timeout: 5000, tags: ["unit", "provider:nanocode"] },
);

for (const [code, expected] of [
  [1000, 2],
  [1008, 1],
] as const) {
  test.live(
    `a stalled socket closing with ${code} opens ${expected} time(s)`,
    () =>
      Effect.promise(async () => {
        let count = 0;
        const server = Bun.serve({
          port: 0,
          fetch(request, server) {
            if (!server.upgrade(request)) return new Response(null, { status: 400 });
          },
          websocket: {
            open(ws) {
              count++;
              ws.close(code);
            },
            message() {},
          },
        });
        try {
          await new Promise<void>((resolve) => {
            socket({
              url: server.url.href,
              session: "stalled",
              onFrame() {},
              onClose: () => resolve(),
              reconnect: { attempts: 1, delayMs: 5 },
            });
          });
          expect(count).toBe(expected);
        } finally {
          server.stop(true);
        }
      }),
    { timeout: 5000, tags: ["unit", "provider:nanocode"] },
  );
}
