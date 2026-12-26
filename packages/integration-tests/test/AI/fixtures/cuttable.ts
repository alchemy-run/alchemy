import * as Effect from "effect/Effect";

/**
 * The Worker behind a proxy whose sockets a case can cut, as a network
 * would: a front end's socket closes, and the session's object knows nothing.
 */
export const cuttable = (target: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      interface Held {
        readonly up: WebSocket;
        readonly waiting: Array<string>;
      }
      const open = new Set<Bun.ServerWebSocket<Held>>();
      const server = Bun.serve<Held>({
        port: 0,
        fetch: (request, server) => {
          const { pathname, search } = new URL(request.url);
          const up = new WebSocket(`${target.replace(/^http/, "ws")}${pathname}${search}`);
          return server.upgrade(request, { data: { up, waiting: [] } })
            ? undefined
            : new Response("Expected a WebSocket", { status: 426 });
        },
        websocket: {
          open: (socket) => {
            const { up, waiting } = socket.data;
            open.add(socket);
            up.onopen = () => {
              for (const message of waiting.splice(0)) up.send(message);
            };
            up.onmessage = (message) => void socket.send(String(message.data));
            up.onclose = () => socket.close();
          },
          message: (socket, message) => {
            const { up, waiting } = socket.data;
            if (up.readyState === 1) up.send(String(message));
            else waiting.push(String(message));
          },
          close: (socket) => {
            open.delete(socket);
            socket.data.up.close();
          },
        },
      });
      return {
        url: `http://localhost:${server.port}`,
        cut: () => {
          for (const socket of open) socket.close(1012, "cut");
        },
        stop: () => server.stop(true),
      };
    }),
    (proxy) => Effect.sync(() => void proxy.stop()),
  );
