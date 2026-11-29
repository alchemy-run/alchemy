// A gateway carries the calls of any binding, so the errors and services of
// what it forwards are not known here.
/** @effect-diagnostics anyUnknownInErrorContext:off */

/**
 * The gateway's side. A gateway host's entry imports this module and the
 * sandbox's own program: it runs the program's Construction with
 * `__ALCHEMY_GATEWAY__` set, so every binding is built here, then answers
 * the sandbox's calls to the clients that Construction kept.
 *
 * Only a gateway's bundle imports this module.
 */
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import {
  decode,
  encode,
  Held,
  makeHeld,
  originOf,
  PROXY_PATH,
  sameText,
  Serving,
  STREAM_ARG_HEADER,
  STREAM_FIELD_HEADER,
  TOKEN_HEADER,
  TOKEN_KEY,
  withStreamArgument,
} from "../Gateway.ts";
import {
  decodeRpcResponseStream,
  encodeRpcError,
  encodeRpcResponseStream,
  ErrorTag,
  RPC_STREAM_HEADER,
} from "../Rpc.ts";
import { runtimeConfigProvider } from "../Runtime.ts";
import { entrypointLayer, stackFromEnv } from "../Runtime/Bootstrap.ts";
import { unpackEnvValue } from "../RuntimeContext.ts";

const reply = (value: unknown, status = 200) =>
  new Response(encode(value), { status, headers: { "content-type": "application/json" } });

interface Call {
  readonly path: ReadonlyArray<string>;
  readonly args?: ReadonlyArray<unknown>;
}

/**
 * Read a call. With a streamed argument, the call is the body's first line
 * and the rest is that argument's stream, read as the binding consumes it.
 */
const readCall = async (request: Request): Promise<Call> => {
  const location = request.headers.get(STREAM_ARG_HEADER);
  if (location === null || request.body === null) return decode(await request.text()) as Call;
  const body = request.body;
  const scope = Scope.makeUnsafe();
  const [head, rest] = await Effect.runPromise(
    Stream.fromReadableStream({ evaluate: () => body, onError: (cause) => cause }).pipe(
      decodeRpcResponseStream,
      Stream.peel(Sink.head()),
      Effect.provideService(Scope.Scope, scope),
    ),
  );
  // Through the gateway's own codec, so bytes in the other arguments survive.
  const call = decode(JSON.stringify(Option.getOrUndefined(head))) as Required<Call>;
  return {
    path: call.path,
    args: withStreamArgument(
      call.args,
      location,
      rest.pipe(Stream.onExit((exit) => Scope.close(scope, exit))),
    ),
  };
};

/** Headers that describe one hop, or the encoding `fetch` already undid. */
const HOP = [
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  TOKEN_HEADER,
];

/**
 * Forward a request under {@link PROXY_PATH} to the origin a binding
 * registered, with that origin's credential, streaming both bodies.
 */
const forward = async (
  request: Request,
  url: URL,
  held: Held["Service"],
  services: Context.Context<never>,
  /** The one origin the request's token opens; `undefined` for the gateway's own. */
  granted: string | undefined,
) => {
  const [id = "", ...rest] = url.pathname.slice(PROXY_PATH.length).split("/");
  if (granted !== undefined && granted !== decodeURIComponent(id)) {
    return new Response("forbidden", { status: 403 });
  }
  const upstream = await Effect.runPromise(held.origin(decodeURIComponent(id)));
  if (Option.isNone(upstream)) {
    return new Response(`the gateway forwards no origin ${id}`, { status: 404 });
  }
  const exit = await Effect.runPromiseExit(upstream.value.pipe(Effect.provideContext(services)));
  if (!Exit.isSuccess(exit)) {
    return new Response(String(Cause.squash(exit.cause)), { status: 502 });
  }
  const allowed =
    exit.value.allow?.({ method: request.method, path: rest.join("/"), search: url.search }) ??
    true;
  if (!allowed) {
    return new Response(`the gateway does not forward this request to ${decodeURIComponent(id)}`, {
      status: 403,
    });
  }
  const headers = new Headers(request.headers);
  // The request's own encoding is forwarded as sent; only the hop's is dropped.
  const encoding = headers.get("content-encoding");
  for (const name of HOP) headers.delete(name);
  if (encoding !== null) headers.set("content-encoding", encoding);
  for (const [name, value] of Object.entries(exit.value.headers)) headers.set(name, value);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await fetch(`${exit.value.url}/${rest.join("/")}${url.search}`, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: "manual",
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
  const answered = new Headers(response.headers);
  for (const name of HOP) answered.delete(name);
  return new Response(response.body, { status: response.status, headers: answered });
};

/**
 * Serve a sandbox's program as its gateway. `env` is the gateway's
 * environment: the values the program's bindings bound at deploy.
 */
export const serve = (
  entrypoint: unknown,
  options?: {
    /**
     * Platform services the program's Construction may use (a Node host's
     * file system, …), or a function of the gateway's environment that
     * builds them.
     */
    readonly services?: Layer.Layer<any> | ((env: Record<string, unknown>) => Layer.Layer<any>);
    /** The gateway's public URL, when the request's own URL is not it. */
    readonly url?: (request: Request) => string;
  },
) => {
  let construction: Promise<Context.Context<never>> | undefined;
  // What this instance's Construction builds for the sandbox.
  const held = Effect.runSync(makeHeld);

  const construct = (env: Record<string, unknown>) => {
    globalThis.__ALCHEMY_RUNTIME__ = true;
    globalThis.__ALCHEMY_GATEWAY__ = true;
    // Bindings read their values from the process environment.
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === "string") process.env[key] = value;
    }
    const layer = entrypointLayer(entrypoint).pipe(
      Layer.provideMerge(stackFromEnv),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(
        typeof options?.services === "function"
          ? options.services(env)
          : (options?.services ?? Layer.empty),
      ),
      Layer.provideMerge(Layer.succeed(ConfigProvider.ConfigProvider, runtimeConfigProvider())),
      Layer.provideMerge(Layer.succeed(Held, held)),
    ) as unknown as Layer.Layer<never>;
    // The scope lives as long as the gateway instance.
    return Effect.runPromise(
      Effect.flatMap(Scope.make(), (scope) => Layer.buildWithScope(layer, scope)),
    );
  };

  // A failure answers with its cause, so the sandbox's defect names it.
  return (request: Request, env: Record<string, unknown>): Promise<Response> =>
    handle(request, env).catch((cause) => {
      // A failed Construction is tried again on the next request.
      construction = undefined;
      return new Response(`the gateway failed: ${cause?.stack ?? cause}`, { status: 500 });
    });

  async function handle(request: Request, env: Record<string, unknown>): Promise<Response> {
    // A load balancer's health check carries no token and learns nothing.
    if (request.method === "GET" && new URL(request.url).pathname === "/") {
      return new Response("ok");
    }
    const expected = unpackEnvValue<unknown>(env[TOKEN_KEY] as string | undefined);
    const secret = Redacted.isRedacted(expected)
      ? String(Redacted.value(expected))
      : typeof expected === "string"
        ? expected
        : "";
    const presented = request.headers.get(TOKEN_HEADER);
    if (secret === "" || presented === null) return new Response("forbidden", { status: 403 });
    const url = new URL(request.url);
    // The gateway's own token opens everything it holds. A token it made
    // for one origin opens that origin, until it expires.
    let granted: string | undefined;
    if (!sameText(presented, secret)) {
      granted = url.pathname.startsWith(PROXY_PATH)
        ? await originOf(secret, presented, Date.now())
        : undefined;
      if (granted === undefined) return new Response("forbidden", { status: 403 });
    }
    // Each call runs knowing the request it answers.
    const services = Context.add(await (construction ??= construct(env)), Serving, {
      url: options?.url?.(request) ?? url.origin,
      secret,
    });
    if (url.pathname.startsWith(PROXY_PATH)) {
      return forward(request, url, held, services, granted);
    }
    const key = decodeURIComponent(url.pathname.slice(1));
    const kept = await Effect.runPromise(held.client(key));
    if (Option.isNone(kept)) {
      return new Response(`the gateway holds no binding ${key}`, { status: 404 });
    }
    const { path, args } = await readCall(request);
    let target: any = kept.value;
    let owner: unknown;
    for (const name of path) {
      // A name like `constructor` or `__proto__` must not reach a prototype.
      if (target === null || target === undefined || !Object.hasOwn(target, name)) {
        return new Response(`${key} has no ${path.join(".")}`, { status: 404 });
      }
      owner = target;
      target = target[name];
    }
    const value = args === undefined ? target : Reflect.apply(target, owner, [...args]);
    const stream = (body: Stream.Stream<unknown, unknown, never>) =>
      new Response(
        Stream.toReadableStream(encodeRpcResponseStream(body) as Stream.Stream<Uint8Array>),
        { headers: { [RPC_STREAM_HEADER]: "ndjson" } },
      );
    // The binding's own services were resolved when it was built; what is
    // left is what the gateway's Construction provides.
    const run = (effect: unknown) =>
      Effect.provideContext(
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- a binding's client, whose services are the gateway's
        (Effect.isEffect(effect) ? effect : Effect.succeed(effect)) as Effect.Effect<
          unknown,
          unknown,
          never
        >,
        services,
      );
    const provided = (body: unknown) =>
      Stream.provideContext(
        // A binding's stream, whose services are the gateway's.
        body as Stream.Stream<unknown, unknown, never>,
        services,
      );
    if (Stream.isStream(value) && !Effect.isEffect(value)) {
      const body: unknown = value;
      return stream(provided(body));
    }
    const exit = await Effect.runPromiseExit(run(value));
    if (Exit.isSuccess(exit)) {
      const result = exit.value;
      if (Stream.isStream(result)) {
        const body: unknown = result;
        return stream(provided(body));
      }
      // A result with one streamed field (an object's body): the value
      // first, then the field's chunks, as they are produced.
      const field =
        result !== null && typeof result === "object"
          ? Object.keys(result).find((name) => Stream.isStream((result as any)[name]))
          : undefined;
      if (field !== undefined) {
        const { [field]: body, ...head } = result as Record<string, unknown>;
        return new Response(
          Stream.toReadableStream(
            encodeRpcResponseStream(
              Stream.concat(Stream.succeed(JSON.parse(encode(head))), provided(body)),
            ) as Stream.Stream<Uint8Array>,
          ),
          { headers: { [STREAM_FIELD_HEADER]: field } },
        );
      }
      return reply(result ?? null);
    }
    const error = Cause.findErrorOption(exit.cause);
    return Option.isSome(error)
      ? reply({ _tag: ErrorTag, error: encodeRpcError(error.value) })
      : new Response(String(Cause.squash(exit.cause)), { status: 500 });
  }
};
