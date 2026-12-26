import { protocolWebSocket } from "@alchemy.run/domain/Api";
import { REAUTHORIZE_CLOSE_CODE } from "@alchemy.run/domain/Platform";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";

const request = {
  _tag: "Request",
  id: "1",
  tag: "Totals.watch",
  payload: {},
  headers: [],
} as const;

const connection = (sockets: TestSocket[], readyState = 1) =>
  protocolWebSocket("https://example.com/api").pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(Socket.WebSocketConstructor, (url) => {
          const socket = new TestSocket(url, readyState);
          sockets.push(socket);
          return socket;
        }),
      ),
    ),
  );

class TestSocket extends EventTarget implements Socket.WebSocketLike {
  readonly url: string;
  readyState: number;

  constructor(url: string, readyState: number) {
    super();
    this.url = url;
    this.readyState = readyState;
  }

  frame(message: object) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify({ requestId: "1", ...message }) }),
    );
  }
  send() {}
  close() {
    this.readyState = 3;
  }
}

for (const event of ["error", "close"]) {
  it.effect(`fails on ${event} before the first frame without retrying`, () => {
    const sockets: TestSocket[] = [];
    return Effect.gen(function* () {
      const protocol = yield* RpcClient.Protocol;
      const read = yield* Effect.forkScoped(protocol.send(0, request));
      yield* TestClock.adjust(0);
      sockets[0]!.dispatchEvent(new Event(event));
      yield* TestClock.adjust(0);
      expect(read.pollUnsafe()).toMatchObject({ _tag: "Failure" });
      const error = yield* Effect.flip(Fiber.join(read));
      expect(error.reason.message).toContain("Totals.watch lost its connection");
      expect(sockets.map((s) => s.readyState)).toEqual([3]);
    }).pipe(Effect.provide(connection(sockets, event === "error" ? 0 : 1)));
  });
}

it.effect("backs off across failed reconnects, resumes the cursor and closes on interrupt", () => {
  const sockets: TestSocket[] = [];
  return Effect.gen(function* () {
    const protocol = yield* RpcClient.Protocol;
    const read = yield* Effect.forkScoped(protocol.send(0, request));
    yield* TestClock.adjust(0);
    sockets[0]!.frame({ _tag: "Chunk", values: [42], cursor: 7 });
    sockets[0]!.dispatchEvent(new Event("close"));
    yield* TestClock.adjust(199);
    expect(sockets).toHaveLength(1);
    yield* TestClock.adjust(1);
    sockets[1]!.dispatchEvent(new Event("close"));
    yield* TestClock.adjust(399);
    expect(sockets).toHaveLength(2);
    yield* TestClock.adjust(1);
    expect(
      sockets.map(({ url }) => JSON.parse(new URL(url).searchParams.get("read")!).cursor),
    ).toEqual([undefined, 7, 7]);
    yield* protocol.send(0, { _tag: "Interrupt", requestId: request.id });
    yield* Fiber.join(read);
    expect(sockets.map((s) => s.readyState)).toEqual([3, 3, 3]);
  }).pipe(Effect.provide(connection(sockets)));
});

it.effect("reauthorizes immediately, retries after a cursorless frame and stops on Exit", () => {
  const sockets: TestSocket[] = [];
  return Effect.gen(function* () {
    const protocol = yield* RpcClient.Protocol;
    const read = yield* Effect.forkScoped(protocol.send(0, { ...request, tag: "Bumps.events" }));
    yield* TestClock.adjust(0);
    sockets[0]!.dispatchEvent(Object.assign(new Event("close"), { code: REAUTHORIZE_CLOSE_CODE }));
    yield* TestClock.adjust(0);
    sockets[1]!.frame({ _tag: "Chunk", values: [{ _tag: "CaughtUp" }] });
    sockets[1]!.dispatchEvent(new Event("close"));
    yield* TestClock.adjust(200);
    sockets[2]!.frame({ _tag: "Exit", exit: { _tag: "Success" } });
    yield* TestClock.adjust(0);
    expect(read.pollUnsafe()).toMatchObject({ _tag: "Success" });
    expect(sockets.map((s) => s.readyState)).toEqual([3, 3, 3]);
  }).pipe(Effect.provide(connection(sockets)));
});
