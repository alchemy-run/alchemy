import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import LiveReadsExpiryWorker from "./fixtures/live-reads-worker.ts";
import { CountingApi } from "./fixtures/live-reads.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers()),
  dev: true,
  sidecar: { omitEnv: ["CLOUDFLARE_"] },
});

/** Watches `id` with a session of `seconds`, and answers when the server closed the read. */
const closeOf = Effect.fn(function* (url: string, id: string, seconds: number) {
  const sockets: Array<WebSocket> = [];
  const start = yield* Clock.currentTimeMillis;
  const headers = { "x-expires": String(start + seconds * 1_000) };
  const api = yield* CountingApi.clientWebSocket(url).pipe(
    Effect.provideService(Socket.WebSocketConstructor, (to, protocols) => {
      const socket = new WebSocket(to, { protocols, headers } as never);
      sockets.push(socket);
      return socket;
    }),
  );
  yield* api.Total.watch(id).pipe(Stream.runDrain, Effect.ignore, Effect.forkScoped);
  // `readyState` leaves OPEN when the close frame arrives. The `close` event waits for the TCP connection.
  yield* Effect.repeat(
    Effect.sync(() => (sockets[0]?.readyState ?? 0) >= WebSocket.CLOSING),
    { schedule: Schedule.spaced("50 millis"), until: (closed) => closed, times: 600 },
  );
  return {
    seconds,
    closed: Math.round(((yield* Clock.currentTimeMillis) - start) / 100) / 10,
  };
}, Effect.scoped);

const add = Effect.fn(function* (url: string, id: string) {
  const api = yield* CountingApi.clientWebSocket(url).pipe(
    Effect.provideService(Socket.WebSocketConstructor, (to) => new WebSocket(to)),
  );
  yield* api.Add({ id }).pipe(Effect.retry({ schedule: Schedule.spaced("300 millis"), times: 30 }));
}, Effect.scoped);

test.provider(
  "live reads on one key close at their own expiry",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { worker } = yield* stack.deploy(
        Effect.gen(function* () {
          return { worker: yield* LiveReadsExpiryWorker };
        }),
      );
      const url = worker.url!;
      const id = `shared-${yield* Effect.sync(() => crypto.randomUUID().slice(0, 8))}`;
      yield* add(url, id);
      const sessions = [4, 6, 8, 10, 12];
      const reads = yield* Effect.forEach(sessions, (seconds) => closeOf(url, id, seconds), {
        concurrency: "unbounded",
      });
      for (const read of reads) {
        expect(read.closed).toBeGreaterThanOrEqual(read.seconds - 1);
        expect(read.closed - read.seconds).toBeLessThan(4);
      }
      yield* stack.destroy();
    }),
  { timeout: 120_000, tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"] },
);
