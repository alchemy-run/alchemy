import { assert, describe, expect, it } from "@alchemy.run/test";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as ErrorReporter from "effect/ErrorReporter";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";
import { safeHttpEffect } from "@/Http";
import * as Rpc from "@/Rpc";

// ---------------------------------------------------------------------------
// In-memory loopback: the server `serveRpc` handler is turned into a Web
// `Request` handler and injected as the `fetch` implementation behind the
// real `FetchHttpClient`. This exercises the full wire protocol (headers,
// JSON bodies, streamed NDJSON / raw bytes) with zero sockets and zero
// container — just the protocol round-tripping in process.
// ---------------------------------------------------------------------------

class BoomError extends Data.TaggedError("BoomError")<{
  readonly code: number;
}> {}

// The fallback handler stands in for the user's non-RPC routes.
const fallback = Effect.succeed(HttpServerResponse.text("fallback", { status: 200 }));

const withRpc = <A, E>(
  shape: Record<string, unknown>,
  use: (stub: any) => Effect.Effect<A, E, any>,
): Effect.Effect<A, E> => {
  const webHandler = HttpEffect.toWebHandler(safeHttpEffect(Rpc.serveRpc(shape, fallback)));
  const fetchImpl = ((url: any, init?: any) =>
    webHandler(new Request(url, init))) as typeof globalThis.fetch;

  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const stub = Rpc.makeFetchRpcStub<any>({
      fetch: (request) => client.execute(request),
      baseUrl: "http://rpc",
    });
    return yield* use(stub);
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, fetchImpl),
  ) as Effect.Effect<A, E>;
};

const shape = {
  ping: () => Effect.succeed("pong"),
  echo: (a: string, b: number) => Effect.succeed({ a, b }),
  maybe: (key: string) => Effect.succeed(key === "present" ? "value" : null),
  identity: (value: unknown) => Effect.succeed(value),
  // JSON has no `undefined`, so the result names which arguments arrived undefined.
  undefinedArgs: (...args: ReadonlyArray<unknown>) =>
    Effect.succeed(args.map((arg) => (arg === undefined ? "undefined" : arg))),
  boomTagged: () => Effect.fail(new BoomError({ code: 42 })),
  boomPlain: () => Effect.fail(new Error("plain boom")),
  countJsonl: (n: number) => Stream.range(1, n).pipe(Stream.map((i) => ({ i }))),
  emptyStream: () => Stream.empty,
  // An INFINITE source: only a truly streaming (lazily-pulled) transport can
  // return a finite prefix of this. A buffer-then-stringify implementation
  // would try to realize the whole stream and never produce a result.
  infinite: () => Stream.iterate(0, (n) => n + 1),
  bytes: () => Stream.fromIterable([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]),
  // Bytes, as an argument and in a result.
  reverse: (input: { readonly bytes: Uint8Array }) =>
    Effect.succeed({ bytes: Uint8Array.from(input.bytes).reverse() }),
  // A stream in the result: the value first, then the stream's chunks.
  download: (size: number) =>
    Effect.succeed({
      ContentLength: size,
      Body: Stream.fromIterable([new Uint8Array(size / 2).fill(7), new Uint8Array(size / 2)]),
    }),
  brokenDownload: () =>
    Effect.succeed({
      Body: Stream.concat(
        Stream.succeed(new Uint8Array(2)),
        Stream.fail(new BoomError({ code: 9 })),
      ),
    }),
  // A stream among the arguments: sent after the others, as it is produced.
  upload: (
    input: { readonly Key: string; readonly Body: Stream.Stream<Uint8Array> },
    tag?: string,
  ) =>
    input.Body.pipe(
      Stream.runFold(
        () => 0,
        (total, part) => total + part.length,
      ),
      Effect.map((length) => ({ Key: input.Key, length, tag: tag ?? "none" })),
    ),
  ingest: (lines: Stream.Stream<{ readonly n: number }>) =>
    Stream.runCollect(lines).pipe(Effect.map((all) => all.map((line) => line.n))),
  failingStream: () =>
    Stream.range(1, 2).pipe(
      Stream.map((i) => ({ i })),
      Stream.concat(Stream.fail(new BoomError({ code: 7 }))),
    ),
  dyingStream: () => Stream.die(new Error("boom")),
  dyingMidStream: () =>
    Stream.range(1, 2).pipe(
      Stream.map((i) => ({ i })),
      Stream.concat(Stream.die(new Error("mid boom"))),
    ),
  interruptedStream: () => Stream.fromEffect(Effect.interrupt),
  failingErrorStream: () => Stream.fail(new Error("boom")),
};

/** The remote error a stream failed with, after checking it is a stream error. */
const remoteStreamError = (result: unknown) => {
  assert(result instanceof Rpc.RpcRemoteStreamError);
  return result.error;
};

/** The defect a stream died with, after checking it arrived as one. */
const remoteStreamDefect = (result: unknown) => {
  const error = remoteStreamError(result);
  assert(Rpc.isRpcDefect(error));
  return error;
};

describe("Rpc fetch protocol", { tags: ["unit", "local"] }, () => {
  describe("value methods (Effect)", () => {
    it.effect("returns a primitive value", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* stub.ping()).toBe("pong");
        }),
      ),
    );

    it.effect("keeps an undefined argument undefined, in any position", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          // A trailing undefined argument is left off, so the callee reads it as undefined too.
          expect(yield* stub.undefinedArgs(undefined, "a", undefined, null, undefined)).toEqual([
            "undefined",
            "a",
            "undefined",
            null,
          ]);
        }),
      ),
    );

    it.effect("round-trips arguments and an object result", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* stub.echo("hi", 7)).toEqual({ a: "hi", b: 7 });
        }),
      ),
    );

    it.effect("supports a null result", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* stub.maybe("absent")).toBe(null);
          expect(yield* stub.maybe("present")).toBe("value");
        }),
      ),
    );

    it.effect("keeps an undefined result undefined, and a null one null", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* stub.identity(undefined)).toBeUndefined();
          expect(yield* stub.identity(null)).toBeNull();
        }),
      ),
    );

    it.effect("round-trips nested/array/null argument shapes", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const value = { a: [1, 2, { b: "x" }], c: null, d: true };
          expect(yield* stub.identity(value)).toEqual(value);
        }),
      ),
    );

    it.effect("is usable as an Effect via .pipe (orDie)", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* stub.ping().pipe(Effect.orDie)).toBe("pong");
        }),
      ),
    );
  });

  describe("error channel", () => {
    it.effect("lifts a remote tagged failure into the error channel", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const error = (yield* stub.boomTagged().pipe(Effect.flip)) as {
            _tag: string;
            code: number;
          };
          expect(error._tag).toBe("BoomError");
          expect(error.code).toBe(42);
        }),
      ),
    );

    it.effect("lifts a remote plain Error into the error channel", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const error = (yield* stub.boomPlain().pipe(Effect.flip)) as {
            name: string;
            message: string;
          };
          expect(error.message).toBe("plain boom");
        }),
      ),
    );

    it.effect("fails an unknown method (404 → RpcCallError)", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const error = (yield* stub.doesNotExist().pipe(Effect.flip)) as {
            _tag: string;
          };
          expect(error._tag).toBe("RpcCallError");
        }),
      ),
    );
  });

  describe("method lookup", () => {
    it.effect("never dispatches Object.prototype members", () =>
      Effect.gen(function* () {
        const webHandler = HttpEffect.toWebHandler(safeHttpEffect(Rpc.serveRpc(shape, fallback)));
        for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
          const response = yield* Effect.promise(() =>
            webHandler(
              new Request(`http://rpc${Rpc.RPC_PATH_PREFIX}${name}`, {
                method: "POST",
                body: "[]",
              }),
            ),
          );
          expect(response.status).toBe(404);
        }
      }),
    );
  });

  describe("streaming methods (Stream)", () => {
    const collect = <T>(streamLike: any) =>
      Effect.gen(function* () {
        const out: T[] = [];
        yield* Stream.runForEach(streamLike, (v: T) =>
          Effect.sync(() => {
            out.push(v);
          }),
        );
        return out;
      });

    it.effect("round-trips an NDJSON object stream", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const items = yield* collect(stub.countJsonl(3));
          expect(items).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);
        }),
      ),
    );

    it.effect("handles an empty stream", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          expect(yield* collect(stub.emptyStream())).toEqual([]);
        }),
      ),
    );

    it.effect("round-trips a raw byte stream (content preserved)", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const chunks = yield* collect<Uint8Array>(stub.bytes());
          const flat = chunks.flatMap((c) => Array.from(c));
          expect(flat).toEqual([1, 2, 3, 4, 5]);
        }),
      ),
    );

    it.effect("consumes an infinite stream incrementally (not buffered)", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          // If the server buffered + stringified the whole stream before
          // responding, an infinite source would never produce a result and
          // this would hit the timeout below. Taking a finite prefix only
          // succeeds because the body is pulled lazily, element by element.
          const out = yield* collect<number>(stub.infinite().pipe(Stream.take(5)));
          expect(out).toEqual([0, 1, 2, 3, 4]);
        }),
      ).pipe(Effect.timeout("15 seconds")),
    );

    it.effect("server stops producing once the client stops consuming (backpressure)", () =>
      Effect.gen(function* () {
        // The shape runs in-process, so this closure-captured array sees
        // exactly how far the server stream was pulled.
        const produced: number[] = [];
        const localShape = {
          counter: () =>
            Stream.iterate(0, (n) => n + 1).pipe(
              Stream.tap((n) => Effect.sync(() => produced.push(n))),
            ),
        };

        const out = yield* withRpc(localShape, (stub) =>
          collect<number>(stub.counter().pipe(Stream.take(3))),
        ).pipe(Effect.timeout("15 seconds"));

        expect(out).toEqual([0, 1, 2]);
        // The client only consumed 3 elements. A streaming transport pulls
        // lazily under backpressure, so the server produces the consumed
        // prefix plus at most a bounded buffer — never the infinite tail a
        // buffer-then-stringify implementation would.
        expect(produced.length).toBeGreaterThanOrEqual(3);
        expect(produced.length).toBeLessThan(10_000);
      }),
    );

    it.effect("lifts a mid-stream failure into RpcRemoteStreamError", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const result = yield* stub.failingStream().pipe(Stream.runCollect, Effect.flip);
          expect((result as { _tag: string })._tag).toBe("RpcRemoteStreamError");
          const error = (result as { error: { _tag: string; code: number } }).error;
          expect(error._tag).toBe("BoomError");
          expect(error.code).toBe(7);
        }),
      ),
    );

    it.effect("delivers values before a mid-stream failure", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const seen: Array<{ i: number }> = [];
          yield* stub.failingStream().pipe(
            Stream.runForEach((v: { i: number }) =>
              Effect.sync(() => {
                seen.push(v);
              }),
            ),
            Effect.flip,
          );
          expect(seen).toEqual([{ i: 1 }, { i: 2 }]);
        }),
      ),
    );

    it.effect(
      "lifts a stream defect into RpcRemoteStreamError carrying an RpcDefect, not its cause",
      () =>
        withRpc(shape, (stub) =>
          Effect.gen(function* () {
            const result = yield* stub.dyingStream().pipe(Stream.runCollect, Effect.flip);
            const defect = remoteStreamDefect(result);
            expect(defect.message).toBe("the remote stream died");
            expect(JSON.stringify(defect)).not.toContain("boom");
          }),
        ),
    );

    it.effect("reports a stream's defect on the server", () =>
      Effect.gen(function* () {
        const reported: Array<string> = [];
        const reporter = ErrorReporter.make(({ error }) => {
          reported.push(error.message);
        });
        const body = yield* Rpc.encodeRpcResponseStream(Stream.die(new Error("secret"))).pipe(
          Stream.decodeText,
          Stream.mkString,
          Effect.provide(ErrorReporter.layer([reporter])),
        );
        expect(reported).toEqual(["secret"]);
        expect(body).not.toContain("secret");
      }),
    );

    it.effect("keeps a defect apart from a typed failure with the same Error", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const failed = yield* stub.failingErrorStream().pipe(Stream.runCollect, Effect.flip);
          const error = remoteStreamError(failed);
          expect(Rpc.isRpcDefect(error)).toBe(false);
          expect(error).toMatchObject({ name: "Error", message: "boom" });
        }),
      ),
    );

    it.effect("delivers values before a mid-stream defect, then fails", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const seen: Array<{ i: number }> = [];
          const result = yield* stub.dyingMidStream().pipe(
            Stream.runForEach((v: { i: number }) =>
              Effect.sync(() => {
                seen.push(v);
              }),
            ),
            Effect.flip,
          );
          expect(seen).toEqual([{ i: 1 }, { i: 2 }]);
          expect(remoteStreamDefect(result).message).toBe("the remote stream died");
        }),
      ),
    );

    it.effect("lifts a stream interrupt into RpcRemoteStreamError carrying an RpcDefect", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const result = yield* stub.interruptedStream().pipe(Stream.runCollect, Effect.flip);
          expect(remoteStreamDefect(result).message).toBe("the remote stream was interrupted");
        }),
      ),
    );

    it.effect("treats a stream-error marker without an `error` key as a failure", () =>
      Effect.gen(function* () {
        // The wire line older servers wrote for a defect or interrupt.
        const line = JSON.stringify({ _tag: Rpc.StreamErrorTag }) + "\n";
        const result = yield* Rpc.decodeRpcResponseStream(
          Stream.succeed(new TextEncoder().encode(line)),
        ).pipe(Stream.runCollect, Effect.flip);
        expect(result).toBeInstanceOf(Rpc.RpcRemoteStreamError);
      }),
    );
  });

  describe("bytes", () => {
    it.effect("cross whole as an argument and in a result, wherever they are", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const reversed = yield* stub.reverse({ bytes: new Uint8Array([1, 2, 255]) });
          expect(reversed.bytes).toBeInstanceOf(Uint8Array);
          expect(Array.from(reversed.bytes)).toEqual([255, 2, 1]);
          // A Node `Buffer` is bytes too, not the array of numbers its `toJSON` gives.
          const buffer = yield* stub.reverse({ bytes: Buffer.from([4, 5]) });
          expect(Array.from(buffer.bytes)).toEqual([5, 4]);
          const big = yield* stub.identity(new Uint8Array(1024 * 1024).fill(3));
          expect(big.length).toBe(1024 * 1024);
          expect(big[big.length - 1]).toBe(3);
        }),
      ),
    );
  });

  describe("a stream inside a value", () => {
    it.effect("a result's stream follows the result, in the pieces it was produced in", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const object = yield* stub.download(1000);
          expect(object.ContentLength).toBe(1000);
          const parts = yield* Stream.runCollect(object.Body as Stream.Stream<Uint8Array>);
          expect(parts.map((part) => [part.length, part[0]])).toEqual([
            [500, 7],
            [500, 0],
          ]);
        }),
      ),
    );

    it.effect("a failure of a result's stream fails that stream, after what came before it", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const object = yield* stub.brokenDownload();
          const seen: Array<number> = [];
          const error = yield* (object.Body as Stream.Stream<Uint8Array, unknown>).pipe(
            Stream.runForEach((part) => Effect.sync(() => void seen.push(part.length))),
            Effect.flip,
          );
          expect(seen).toEqual([2]);
          expect(error).toBeInstanceOf(Rpc.RpcRemoteStreamError);
          expect((error as Rpc.RpcRemoteStreamError).error).toMatchObject({
            _tag: "BoomError",
            code: 9,
          });
        }),
      ),
    );

    it.effect("an argument's stream is sent after the call, beside its other arguments", () =>
      withRpc(shape, (stub) =>
        Effect.gen(function* () {
          const Body = Stream.fromIterable([new Uint8Array(300_000), new Uint8Array(700_000)]);
          expect(yield* stub.upload({ Key: "big.bin", Body }, "tagged")).toEqual({
            Key: "big.bin",
            length: 1_000_000,
            tag: "tagged",
          });
          // The stream is the argument itself, and its elements are any values.
          expect(yield* stub.ingest(Stream.make({ n: 1 }, { n: 2 }))).toEqual([1, 2]);
        }),
      ),
    );
  });

  describe("fallback routing", () => {
    it.effect("non-RPC requests fall through to the fallback handler", () =>
      Effect.gen(function* () {
        const webHandler = HttpEffect.toWebHandler(safeHttpEffect(Rpc.serveRpc(shape, fallback)));
        const res = yield* Effect.promise(() => webHandler(new Request("http://rpc/not-rpc")));
        expect(res.status).toBe(200);
        expect(yield* Effect.promise(() => res.text())).toBe("fallback");
      }),
    );
  });

  // -------------------------------------------------------------------------
  // Nested RPC: a shape method that *forwards* another RPC call returns an
  // `asEffectOrStream` value — an `Effect` that is ALSO branded as a `Stream`
  // so a single return is usable either way. This is exactly the shape of a
  // Worker→DO→Container chain (e.g. `readObjectRpc: (k) => container.readObject(k)`).
  // The dispatcher MUST run it as an effect rather than mis-detecting the
  // brand and serving it as a stream envelope (which decodes to `{channel:{}}`
  // on the caller). See `serveRpc` and the Worker/DO bridges.
  // -------------------------------------------------------------------------
  describe("nested RPC (asEffectOrStream forwarding)", () => {
    const nested = {
      // value method forwarding a nested call that resolves to a value
      forwardValue: (k: string) => Rpc.asEffectOrStream(Effect.succeed(`deep:${k}`)),
      // value method forwarding a nested call that resolves to a Stream
      forwardStream: (n: number) =>
        Rpc.asEffectOrStream(Effect.succeed(Stream.range(1, n).pipe(Stream.map((i) => ({ i }))))),
    };

    it.effect("a forwarded value round-trips as a value (not a Stream)", () =>
      withRpc(nested, (stub) =>
        Effect.gen(function* () {
          const value = yield* stub.forwardValue("x");
          expect(value).toBe("deep:x");
        }),
      ),
    );

    it.effect("a forwarded Stream round-trips as a Stream", () =>
      withRpc(nested, (stub) =>
        Effect.gen(function* () {
          const out: Array<{ i: number }> = [];
          yield* Stream.runForEach(stub.forwardStream(3), (v: { i: number }) =>
            Effect.sync(() => {
              out.push(v);
            }),
          );
          expect(out).toEqual([{ i: 1 }, { i: 2 }, { i: 3 }]);
        }),
      ),
    );
  });

  // -------------------------------------------------------------------------
  // Benchmark: the loopback exercises the FULL wire protocol (serialize args →
  // serveRpc → JSON response → decode) with zero sockets and zero container,
  // so it isolates the RPC layer's per-call overhead from network latency.
  // This is the quantitative backstop for "RPC is not the bottleneck": a
  // catastrophic regression (accidental buffering, O(n)-per-call work, a real
  // socket sneaking in) blows the per-call ceiling, while normal network jitter
  // (the 400-700ms seen against a live container's R2 read) lives entirely
  // outside this measurement.
  // -------------------------------------------------------------------------
  describe("performance", () => {
    const N = 2_000;
    // In-process protocol overhead is sub-millisecond; a generous ceiling so
    // the assertion only trips on a real regression, never on a slow CI box.
    const MAX_MS_PER_CALL = 5;

    const benchmark = (
      label: string,
      stub: any,
      call: (stub: any) => Effect.Effect<unknown, unknown, any>,
      expected: unknown,
    ) =>
      Effect.gen(function* () {
        // Warm the JIT + connection-less path, and assert correctness once so
        // the timing loop below isn't measuring a broken (e.g. erroring) path.
        expect(yield* call(stub)).toEqual(expected);
        const start = yield* Effect.sync(() => performance.now());
        for (let i = 0; i < N; i++) {
          yield* call(stub);
        }
        const elapsed = yield* Effect.sync(() => performance.now() - start);
        const perCall = elapsed / N;
        yield* Effect.logInfo(
          `RPC ${label}: ${perCall.toFixed(4)} ms/call ` +
            `(${N} calls in ${elapsed.toFixed(0)} ms)`,
        );
        expect(perCall).toBeLessThan(MAX_MS_PER_CALL);
      });

    it.effect(
      "no-arg value-method RPC overhead stays sub-millisecond",
      () => withRpc(shape, (stub) => benchmark("ping", stub, (s) => s.ping(), "pong")),
      { timeout: 60_000 },
    );

    it.effect(
      "arg + object-result RPC overhead stays sub-millisecond",
      () =>
        withRpc(shape, (stub) =>
          benchmark("echo", stub, (s) => s.echo("hi", 7), { a: "hi", b: 7 }),
        ),
      { timeout: 60_000 },
    );
  });
});

describe("Rpc method addressing", { tags: ["unit", "local"] }, () => {
  it.effect("reads the method from the pathname only", () =>
    Effect.sync(() => {
      const of = (url: string) => Rpc.rpcMethodOf({ url });
      expect(of("https://worker/__rpc__/increment")).toBe("increment");
      expect(of("/__rpc__/increment?x=1#top")).toBe("increment");
      expect(of("/base/__rpc__/get%20all")).toBe("get all");
      expect(of("/__rpc__/")).toBe("");
      expect(of("https://worker/page?next=/__rpc__/increment")).toBeUndefined();
      expect(of("https://worker/page#/__rpc__/increment")).toBeUndefined();
      expect(of("https://worker/")).toBeUndefined();
    }),
  );
});

describe("Rpc result encoding", { tags: ["unit", "local"] }, () => {
  it.effect("keeps an undefined result undefined, and a null one null", () =>
    Effect.sync(() => {
      const roundTrip = (value: unknown) => Rpc.decodeRpcAnswer(Rpc.encodeRpcAnswer(value));
      expect(roundTrip(undefined)).toBeUndefined();
      expect(roundTrip(null)).toBeNull();
      expect(roundTrip({ a: [1, null] })).toEqual({ a: [1, null] });
      // A callee on an earlier version answers plain JSON.
      expect(Rpc.decodeRpcAnswer("null")).toBeNull();
      expect(Rpc.decodeRpcAnswer(`{"a":1}`)).toEqual({ a: 1 });
    }),
  );
});

describe("Rpc argument encoding", { tags: ["unit", "local"] }, () => {
  const roundTrip = (args: ReadonlyArray<unknown>) => Rpc.decodeRpcArgs(Rpc.encodeRpcArgs(args));

  it.effect("keeps an undefined argument undefined, in any position", () =>
    Effect.gen(function* () {
      expect(yield* roundTrip(["a", undefined, null, undefined])).toEqual(["a", undefined, null]);
      expect((yield* roundTrip(["path", undefined]))[1]).toBeUndefined();
      expect(yield* roundTrip([undefined, 1])).toEqual([undefined, 1]);
      expect(yield* roundTrip([{ a: undefined, b: null }, [undefined]])).toEqual([
        { b: null },
        [null],
      ]);
    }),
  );

  it.effect("leaves trailing undefined arguments off, as a callee on any version reads them", () =>
    Effect.sync(() => {
      expect(Rpc.encodeRpcArgs(["path", undefined])).toBe(`["path"]`);
      expect(Rpc.encodeRpcArgs([undefined, undefined])).toBe(`[]`);
      // Followed by a defined argument, it goes as a marker.
      expect(JSON.parse(Rpc.encodeRpcArgs([undefined, 1]))[0]).not.toBeNull();
    }),
  );

  it.effect("decodes arguments a caller sent as plain JSON", () =>
    Effect.gen(function* () {
      expect(yield* Rpc.decodeRpcArgs(JSON.stringify(["a", 1, null, { b: [2] }]))).toEqual([
        "a",
        1,
        null,
        { b: [2] },
      ]);
      expect(yield* Rpc.decodeRpcArgs("")).toEqual([]);
    }),
  );

  it.effect("fails with RpcDecodeError on anything but a JSON array", () =>
    Effect.gen(function* () {
      for (const text of ["{", `{"a":1}`, `"a"`]) {
        const error = yield* Effect.flip(Rpc.decodeRpcArgs(text));
        expect(error._tag).toBe("RpcDecodeError");
      }
    }),
  );
});
