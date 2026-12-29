import { assert, describe, expect, it } from "@alchemy.run/test";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Binding from "@/Binding.ts";
import * as Gateway from "@/Gateway.ts";
import { serve } from "@/Gateway/Serve.ts";
import { decodeFramedResponse, isRpcDefect, RpcRemoteStreamError } from "@/Rpc.ts";
import { createHostRuntimeContext } from "@/Runtime/Process.ts";
import { packEnvValue, RuntimeContext } from "@/RuntimeContext.ts";

// ---------------------------------------------------------------------------
// A sandbox and its gateway in one process. The same program is constructed
// twice, as on a real host: once as the gateway (`serve`), where its bindings
// are built, and once as the sandbox, where each binding is a stand-in that
// calls the gateway. The sandbox's HTTP client is the gateway's handler, so
// every call crosses the real wire format with no socket.
// ---------------------------------------------------------------------------

class NoteMissing extends Data.TaggedError("NoteMissing")<{ readonly key: string }> {}

/** A client with every shape a binding's client takes. */
const notes = (name: string) => ({
  // An Effect member.
  name: Effect.succeed(name),
  // Methods.
  put: (key: string, value: unknown) => Effect.succeed({ key, value }),
  args: (...args: ReadonlyArray<unknown>) =>
    Effect.succeed(args.map((arg) => (arg === undefined ? "undefined" : arg))),
  same: (value: unknown) => Effect.succeed(value),
  get: (key: string) => Effect.fail(new NoteMissing({ key })),
  crash: () => Effect.die(new Error("the binding crashed")),
  // A member of a member.
  folder: { list: () => Effect.succeed(["a", "b"]) },
  // Bytes, as an argument and in a result.
  reverse: (input: { readonly bytes: Uint8Array }) =>
    Effect.succeed({ bytes: Uint8Array.from(input.bytes).reverse() }),
  // A stream as the result.
  ticks: (count: number) => Stream.range(1, count).pipe(Stream.map((n) => ({ n }))),
  // A stream that crashes after its first element.
  crashingTicks: () => Stream.concat(Stream.succeed({ n: 1 }), Stream.die(new Error("secret"))),
  // A stream in the result.
  download: (size: number) =>
    Effect.succeed({
      ContentLength: size,
      Body: Stream.fromIterable([
        new Uint8Array(size / 2).fill(7),
        new Uint8Array(size / 2).fill(9),
      ]),
    }),
  // A stream among the arguments.
  upload: (input: { readonly Key: string; readonly Body: Stream.Stream<Uint8Array> }) =>
    input.Body.pipe(
      Stream.runFold(
        () => 0,
        (total, part) => total + part.length,
      ),
      Effect.map((length) => ({ Key: input.Key, length })),
    ),
});

interface Notes extends Binding.Service<
  Notes,
  "Test.Notes",
  (name: string) => Effect.Effect<ReturnType<typeof notes>>
> {}
const Notes = Binding.Service<Notes>("Test.Notes");

/** A binding whose client is a function. */
interface Shout extends Binding.Service<
  Shout,
  "Test.Shout",
  () => Effect.Effect<(text: string) => Effect.Effect<string>>
> {}
const Shout = Binding.Service<Shout>("Test.Shout");

/** A binding a CLI in the sandbox speaks to by itself, through the gateway. */
interface Repo extends Binding.Service<
  Repo,
  "Test.Repo",
  () => Effect.Effect<{ readonly remote: Effect.Effect<Gateway.Origin> }>
> {}
const Repo = Binding.Service<Repo>("Test.Repo");

const UPSTREAM = "https://upstream.invalid/acme/repo";

const Bindings = Layer.mergeAll(
  Layer.succeed(Notes, (name: string) => Effect.succeed(notes(name))),
  Layer.succeed(Shout, () => Effect.succeed((text: string) => Effect.succeed(text.toUpperCase()))),
  Layer.succeed(Repo, () =>
    Effect.map(
      Gateway.proxy(
        "Test.Repo()",
        Effect.succeed({
          url: UPSTREAM,
          headers: { authorization: "Bearer the-real-credential" },
          allow: ({ path }) => path.startsWith("info/"),
        }),
      ),
      (remote) => ({ remote }),
    ),
  ),
);

// As long as a real one: 32 random bytes in hex.
const SECRET = "the-gateway-secret".padEnd(64, "0");
const GATEWAY = "http://gateway";

const flags = (runtime: boolean | undefined, gateway: boolean | undefined) =>
  Effect.sync(() => {
    globalThis.__ALCHEMY_RUNTIME__ = runtime;
    globalThis.__ALCHEMY_GATEWAY__ = gateway;
  });

/** What a host injects into the gateway and into the sandbox. */
const ENV: Record<string, string> = {
  ALCHEMY_STACK_NAME: "gateway-test",
  ALCHEMY_STAGE: "test",
  [Gateway.TOKEN_KEY]: SECRET,
  [Gateway.SANDBOX_URL_KEY]: GATEWAY,
  [Gateway.SANDBOX_TOKEN_KEY]: packEnvValue(Redacted.make(SECRET)),
};

type Handle = (request: Request) => Promise<Response>;

interface Sandbox {
  readonly notes: ReturnType<typeof notes>;
  readonly shout: (text: string) => Effect.Effect<string>;
  readonly repo: { readonly remote: Effect.Effect<Gateway.Origin> };
  /** A request to the gateway, as anything in the sandbox could send it. */
  readonly handle: Handle;
  /** Every request the gateway forwarded upstream. */
  readonly forwarded: Array<Request>;
  /** Every call the sandbox sent its gateway. */
  readonly sent: Array<Request>;
}

/**
 * Construct the program as the gateway and as the sandbox, and hand `use`
 * the sandbox's clients.
 */
const withGateway = <A, E>(
  use: (sandbox: Sandbox) => Effect.Effect<A, E>,
  gateway?: { readonly answerEarly?: boolean },
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    // The host injects these into the process; both sides read them there.
    const before = yield* Effect.sync(() => {
      const before = Object.keys(ENV).map((key) => [key, process.env[key]] as const);
      Object.assign(process.env, ENV);
      return before;
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const [key, value] of before) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }),
    );
    yield* Effect.addFinalizer(() => flags(undefined, undefined));

    // The gateway forwards with `fetch`: here, to a recorded upstream.
    const forwarded: Array<Request> = [];
    const original = globalThis.fetch;
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          forwarded.push(new Request(input, init));
          return new Response("refs", { headers: { "x-upstream": "yes" } });
        }) as typeof fetch;
      }),
      () => Effect.sync(() => void (globalThis.fetch = original)),
    );

    /** The program, whichever side constructs it. */
    const program = (client: Layer.Layer<never> = Layer.empty) =>
      Effect.gen(function* () {
        return {
          notes: yield* Notes("mine"),
          shout: yield* Shout(),
          repo: yield* Repo(),
        };
      }).pipe(
        Effect.provide(
          Bindings.pipe(
            Layer.provide(
              Layer.effect(
                Gateway.Gateway,
                Gateway.make(Effect.die("a gateway is only deployed at deploy"), {
                  type: "Test.Host",
                }),
                // How this side reaches the gateway.
              ).pipe(Layer.provide(client)),
            ),
            // What `Platform` provides every host's program.
            Layer.provideMerge(
              Layer.effect(Gateway.Host, Effect.flatMap(RuntimeContext, Gateway.makeHost)).pipe(
                Layer.provideMerge(
                  Layer.succeed(RuntimeContext, createHostRuntimeContext("Test.Host")("Sandbox")),
                ),
              ),
            ),
          ),
        ),
      );

    const served = yield* serve(program(), { env: ENV, ...gateway });
    const handle: Handle = (request) =>
      Effect.runPromise(
        served.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
          Effect.map(HttpServerResponse.toWeb),
        ),
      );

    // As the gateway: its Construction runs on its first request.
    yield* flags(true, true);
    const first = yield* Effect.promise(() =>
      handle(new Request(`${GATEWAY}/nothing`, { headers: { [Gateway.TOKEN_HEADER]: SECRET } })),
    );
    expect(yield* Effect.promise(() => first.text())).toBe("the gateway holds no binding nothing");

    // As the sandbox: its requests go to the gateway's handler.
    yield* flags(true, false);
    const sent: Array<Request> = [];
    const sandbox = yield* program(
      FetchHttpClient.layer.pipe(
        Layer.provide(
          Layer.succeed(FetchHttpClient.Fetch, ((input, init) => {
            const request = new Request(input as string, init);
            sent.push(request.clone());
            return handle(request);
          }) as typeof globalThis.fetch),
        ),
      ) as Layer.Layer<never>,
    );
    return yield* use({ ...sandbox, handle, forwarded, sent });
  }).pipe(Effect.scoped) as Effect.Effect<A, E>;

/** These tests set the process's phase flags, its environment and `fetch`. */
const options = { exclusive: true, timeout: 30_000 } as const;

const status = (handle: Handle, path: string, init?: RequestInit) =>
  Effect.promise(() => handle(new Request(`${GATEWAY}${path}`, init))).pipe(
    Effect.map((response) => response.status),
  );

/** A body of one frame of JSON, as a sandbox sends a call's arguments. */
const framed = (json: string) => {
  const payload = new TextEncoder().encode(json);
  const body = new Uint8Array(5 + payload.length);
  new DataView(body.buffer).setUint32(1, payload.length);
  body.set(payload, 5);
  return body;
};

const withToken = (token: string, init?: RequestInit): RequestInit => ({
  ...init,
  headers: { ...(init?.headers as Record<string, string>), [Gateway.TOKEN_HEADER]: token },
});

describe("a sandbox's bindings run in its gateway", { tags: ["unit", "local"] }, () => {
  it.effect(
    "a method, an Effect member, a member of a member and a function client",
    () =>
      withGateway(({ notes, shout }) =>
        Effect.gen(function* () {
          expect(yield* notes.put("k", { n: 1 })).toEqual({ key: "k", value: { n: 1 } });
          expect(yield* notes.name).toBe("mine");
          expect(yield* notes.folder.list()).toEqual(["a", "b"]);
          expect(yield* shout("quiet")).toBe("QUIET");
          // An `undefined` argument stays `undefined`, wherever it is.
          expect(yield* notes.args("a", undefined, 1)).toEqual(["a", "undefined", 1]);
          // So does a result, and `null` stays `null`.
          expect(yield* notes.same(undefined)).toBeUndefined();
          expect(yield* notes.same(null)).toBeNull();
        }),
      ),
    options,
  );

  it.effect(
    "a binding's own failure is the call's failure, with its tag and fields",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(notes.get("lost"));
          expect(error).toMatchObject({ _tag: "NoteMissing", key: "lost" });
        }),
      ),
    options,
  );

  it.effect(
    "a binding that crashes is a defect of the call, named as the gateway's",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(notes.crash());
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const defect = Cause.squash(exit.cause) as Gateway.GatewayError;
            expect(defect._tag).toBe("GatewayError");
            expect(defect.binding).toBe('Test.Notes("mine")');
            expect(String(defect.cause)).toContain("the binding crashed");
          }
        }),
      ),
    options,
  );

  it.effect(
    "bytes cross whole, as an argument and in a result",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const reversed = yield* notes.reverse({ bytes: new Uint8Array([1, 2, 255]) });
          expect(reversed.bytes).toBeInstanceOf(Uint8Array);
          expect(Array.from(reversed.bytes)).toEqual([255, 2, 1]);
          // A Node `Buffer` is bytes too.
          const buffer = yield* notes.reverse({ bytes: Buffer.from([4, 5]) });
          expect(Array.from(buffer.bytes)).toEqual([5, 4]);
        }),
      ),
    options,
  );

  it.effect(
    "bytes cross as bytes, not base64",
    () =>
      withGateway(({ notes, sent }) =>
        Effect.gen(function* () {
          const bytes = new Uint8Array(1024 * 1024).map((_, i) => i % 251);
          const reversed = yield* notes.reverse({ bytes });
          expect(reversed.bytes).toEqual(bytes.slice().reverse());
          // Base64 would send a third more than the bytes.
          const body = yield* Effect.promise(() => sent.at(-1)!.arrayBuffer());
          expect(body.byteLength).toBeLessThan(bytes.length + 1024);
        }),
      ),
    options,
  );

  it.effect(
    "a stream comes back as a stream",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          expect(yield* Stream.runCollect(notes.ticks(3))).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
        }),
      ),
    options,
  );

  it.effect(
    "a stream that crashes fails after what came before it, without its cause",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const seen: Array<{ readonly n: number }> = [];
          const exit = yield* notes.crashingTicks().pipe(
            Stream.runForEach((tick) => Effect.sync(() => seen.push(tick))),
            Effect.exit,
          );
          expect(seen).toEqual([{ n: 1 }]);
          assert(Exit.isFailure(exit));
          // The client's type is the binding's, which cannot fail.
          const error = Cause.squash(exit.cause);
          assert(error instanceof RpcRemoteStreamError);
          assert(isRpcDefect(error.error));
          expect(error.error.message).toBe("the remote stream died");
          expect(JSON.stringify(error.error)).not.toContain("secret");
        }),
      ),
    options,
  );

  it.effect(
    "a result's stream is read after the result, in the pieces it was produced in",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const object = yield* notes.download(1024 * 1024);
          expect(object.ContentLength).toBe(1024 * 1024);
          const parts = yield* Stream.runCollect(object.Body);
          expect(parts.map((part) => [part.length, part[0]])).toEqual([
            [512 * 1024, 7],
            [512 * 1024, 9],
          ]);
        }),
      ),
    options,
  );

  it.effect(
    "an argument's stream is sent after the call, beside its other arguments",
    () =>
      withGateway(({ notes }) =>
        Effect.gen(function* () {
          const Body = Stream.fromIterable([new Uint8Array(300_000), new Uint8Array(700_000)]);
          expect(yield* notes.upload({ Key: "big.bin", Body })).toEqual({
            Key: "big.bin",
            length: 1_000_000,
          });
        }),
      ),
    options,
  );

  it.effect(
    "a request without the gateway's token learns nothing",
    () =>
      withGateway(({ handle }) =>
        Effect.gen(function* () {
          const call = `/${encodeURIComponent('Test.Notes("mine")')}/name`;
          expect(yield* status(handle, call, withToken(SECRET))).toBe(200);
          expect(yield* status(handle, call)).toBe(403);
          expect(yield* status(handle, call, withToken(`${SECRET}x`))).toBe(403);
          expect(yield* status(handle, call, withToken(""))).toBe(403);
          // A load balancer's health check is answered, and says nothing.
          expect(yield* status(handle, "/")).toBe(200);
        }),
      ),
    options,
  );

  it.effect(
    "a call reaches the client's own members, and nothing they inherit",
    () =>
      withGateway(({ handle }) =>
        Effect.gen(function* () {
          const client = `/${encodeURIComponent('Test.Notes("mine")')}`;
          const post = withToken(SECRET, { method: "POST", body: framed("[]") });
          expect(yield* status(handle, `${client}/folder/list`, post)).toBe(200);
          for (const path of [
            "/constructor",
            "/__proto__",
            "/toString",
            "/put/call",
            "/put/constructor",
            "/folder/list/bind",
            "/missing",
          ]) {
            expect(yield* status(handle, `${client}${path}`, post)).toBe(404);
            expect(yield* status(handle, `${client}${path}`, withToken(SECRET))).toBe(404);
          }
          expect(yield* status(handle, "/Test.Other()", post)).toBe(404);
        }),
      ),
    options,
  );

  it.effect(
    "a host that asks for it answers a call before its arguments have all arrived",
    () =>
      withGateway(
        ({ handle }) =>
          Effect.gen(function* () {
            // A proxy that holds a large upload until the answer begins (Fly's)
            // would otherwise never pass the rest of it on.
            let finish!: () => void;
            const body = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(framed("[[]]").subarray(0, 3));
                finish = () => {
                  controller.enqueue(framed("[[]]").subarray(3));
                  controller.close();
                };
              },
            });
            const answered = yield* Effect.promise(() =>
              handle(
                new Request(`${GATEWAY}/${encodeURIComponent('Test.Notes("mine")')}/args`, {
                  method: "POST",
                  body,
                  duplex: "half",
                  headers: { [Gateway.TOKEN_HEADER]: SECRET },
                } as RequestInit),
              ),
            );
            expect(answered.status).toBe(200);
            finish();
            const value = yield* decodeFramedResponse({
              stream: Stream.fromReadableStream({
                evaluate: () => answered.body!,
                onError: (cause) => cause,
              }),
            });
            expect(value).toEqual([[]]);
          }),
        { answerEarly: true },
      ),
    options,
  );

  it.effect(
    "a forwarded body keeps its length, so an upload is not sent chunked",
    () =>
      withGateway(({ repo, handle, forwarded }) =>
        Effect.gen(function* () {
          const remote = yield* repo.remote;
          const body = new Uint8Array(1000).fill(7);
          const answered = yield* Effect.promise(() =>
            handle(
              new Request(`${remote.url}/info/upload`, {
                method: "PUT",
                // A stream, as the request reaches a gateway, with its declared length.
                body: new Blob([body]).stream(),
                duplex: "half",
                headers: { ...remote.headers, "content-length": String(body.length) },
              } as RequestInit),
            ),
          );
          expect(answered.status).toBe(200);
          expect(forwarded[0]!.headers.get("content-length")).toBe("1000");
          expect((yield* Effect.promise(() => forwarded[0]!.arrayBuffer())).byteLength).toBe(1000);
        }),
      ),
    options,
  );

  it.effect(
    "an origin's token opens that origin's allowed requests, and nothing else",
    () =>
      withGateway(({ repo, handle, forwarded }) =>
        Effect.gen(function* () {
          const remote = yield* repo.remote;
          // The sandbox is given the gateway, and a token that is not its secret.
          expect(remote.url).toBe(`${GATEWAY}/~proxy/${encodeURIComponent("Test.Repo()")}`);
          const token = remote.headers[Gateway.TOKEN_HEADER]!;
          expect(token).not.toBe(SECRET);
          expect(JSON.stringify(remote)).not.toContain("the-real-credential");

          const path = new URL(remote.url).pathname;
          const answered = yield* Effect.promise(() =>
            handle(new Request(`${remote.url}/info/refs?service=x`, withToken(token))),
          );
          expect(answered.status).toBe(200);
          expect(answered.headers.get("x-upstream")).toBe("yes");
          // Upstream got the real credential, and never the gateway's token.
          expect(forwarded).toHaveLength(1);
          expect(forwarded[0]!.url).toBe(`${UPSTREAM}/info/refs?service=x`);
          expect(forwarded[0]!.headers.get("authorization")).toBe("Bearer the-real-credential");
          expect(forwarded[0]!.headers.get(Gateway.TOKEN_HEADER)).toBeNull();

          // Behind a host that ends TLS, the sandbox is handed the scheme it used.
          const call = `/${encodeURIComponent("Test.Repo()")}/remote`;
          const remoteAnswer = yield* Effect.promise(() =>
            handle(
              new Request(`${GATEWAY}${call}`, {
                headers: { [Gateway.TOKEN_HEADER]: SECRET, "x-forwarded-proto": "https" },
              }),
            ),
          );
          // Read as the sandbox reads a binding's answer.
          const behindTls = (yield* decodeFramedResponse({
            stream: Stream.fromReadableStream({
              evaluate: () => remoteAnswer.body!,
              onError: (cause) => cause,
            }),
          })) as Gateway.Origin;
          expect(behindTls.url).toBe(`https://gateway/~proxy/${encodeURIComponent("Test.Repo()")}`);

          // What the binding does not allow is not forwarded.
          expect(yield* status(handle, `${path}/pulls`, withToken(token))).toBe(403);
          // The token opens no other origin, and calls no binding.
          expect(yield* status(handle, "/~proxy/Other/info/refs", withToken(token))).toBe(403);
          expect(
            yield* status(
              handle,
              `/${encodeURIComponent('Test.Notes("mine")')}/name`,
              withToken(token),
            ),
          ).toBe(403);
          expect(yield* status(handle, `${path}/info/refs`, withToken(`${token}x`))).toBe(403);
          expect(forwarded).toHaveLength(1);
          // The gateway's own token forwards to an origin it holds, and to no other.
          expect(yield* status(handle, `${path}/info/refs`, withToken(SECRET))).toBe(200);
          expect(yield* status(handle, "/~proxy/Other/info/refs", withToken(SECRET))).toBe(404);
        }),
      ),
    options,
  );
});
