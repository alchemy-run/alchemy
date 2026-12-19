// A gateway carries the calls of any binding, so the errors and services of
// what it forwards are not known here.
/** @effect-diagnostics anyUnknownInErrorContext:off */

/**
 * The gateway's side. A gateway host's entry imports this module and the
 * sandbox's own program: it runs the program's Construction in a bundle
 * built with `__ALCHEMY_GATEWAY__` (see `Gateway.programPlugin`), so every
 * binding is built here, then answers the sandbox's calls to the clients
 * that Construction kept.
 *
 * Only a gateway's bundle imports this module.
 */
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import { Mac } from "effect/crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpMethod } from "effect/http/HttpMethod";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  Held,
  makeHeld,
  ORIGIN_TOKEN_TTL,
  PROXY_PATH,
  Serving,
  TOKEN_HEADER,
  TOKEN_KEY,
} from "../Gateway.ts";
import { answerFramed, decodeFramedRequest } from "../Rpc.ts";
import { runtimeConfigProvider } from "../Runtime.ts";
import { entrypointLayer, stackFromEnv } from "../Runtime/Bootstrap.ts";
import { readEnvValue, unpackEnvValue, type BaseRuntimeContext } from "../RuntimeContext.ts";
import { Identity } from "./Host.ts";
import { originOf, originToken } from "./Token.ts";

/** Headers that describe one hop, or the encoding the client already undid. */
const HOP = [
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  TOKEN_HEADER,
];

/** Whether `presented` is `secret`, compared in constant time. */
const sameSecret = (presented: string, secret: string) => {
  const bytes = new TextEncoder();
  return Mac.timingSafeEqual(bytes.encode(presented), bytes.encode(secret));
};

const text = (body: string, status: number) => HttpServerResponse.text(body, { status });

/** A response whose streamed body is read later, with the services it was made with. */
const withServices = (
  response: HttpServerResponse.HttpServerResponse,
  services: Context.Context<never>,
) =>
  response.body._tag === "Stream"
    ? HttpServerResponse.setBody(
        response,
        HttpBody.stream(
          Stream.provideContext(response.body.stream, services),
          response.body.contentType,
          response.body.contentLength,
        ),
      )
    : response;

/**
 * Where the sandbox reached the gateway: the URL it called (a Worker sees
 * it whole), or the `Host` a server behind a load balancer was called by.
 * A host that ends TLS in front of the gateway (a Lambda Web Function, a
 * load balancer) hands it a plain `http` request and says what the sandbox
 * used in `x-forwarded-proto`.
 */
const publicUrl = (request: HttpServerRequest) => {
  const forwarded = request.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
  if (!URL.canParse(request.originalUrl)) {
    return `${forwarded ?? "https"}://${request.headers.host}`;
  }
  const url = new URL(request.originalUrl);
  return `${forwarded ?? url.protocol.slice(0, -1)}://${url.host}`;
};

/**
 * A streamed body that keeps its length. Node and Bun send the
 * `content-length` header a stream is given; a Worker sends only a stream
 * that runs through its `FixedLengthStream`.
 */
const withLength = (body: BodyInit | null | undefined, length: number) => {
  const Fixed = (
    globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array> }
  ).FixedLengthStream;
  return Fixed !== undefined && body instanceof ReadableStream
    ? body.pipeThrough(new Fixed(length))
    : body;
};

/**
 * Forward a request under {@link PROXY_PATH} to the origin a binding
 * registered, with that origin's credential, streaming both bodies.
 */
const forward = Effect.fnUntraced(function* (
  request: HttpServerRequest,
  url: URL,
  held: Held["Service"],
  /** The one origin the request's token opens; `undefined` for the gateway's own. */
  granted: string | undefined,
) {
  const [id = "", ...rest] = url.pathname.slice(PROXY_PATH.length).split("/");
  const origin = decodeURIComponent(id);
  if (granted !== undefined && granted !== origin) return text("forbidden", 403);
  const upstream = yield* held.origin(origin);
  if (Option.isNone(upstream)) return text(`the gateway forwards no origin ${id}`, 404);
  const resolved = yield* Effect.exit(upstream.value);
  if (!Exit.isSuccess(resolved)) return text(String(Cause.squash(resolved.cause)), 502);
  const path = rest.join("/");
  const allowed =
    resolved.value.allow?.({ method: request.method, path, search: url.search }) ?? true;
  if (!allowed) return text(`the gateway does not forward this request to ${origin}`, 403);
  const headers: Record<string, string> = { ...request.headers };
  // The request's own encoding is forwarded as sent; only the hop's is dropped.
  const encoding = headers["content-encoding"];
  for (const name of HOP) delete headers[name];
  if (encoding !== undefined) headers["content-encoding"] = encoding;
  for (const [name, value] of Object.entries(resolved.value.headers)) {
    headers[name.toLowerCase()] = value;
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const outgoing = HttpClientRequest.make(request.method as HttpMethod)(
    `${resolved.value.url}/${path}${url.search}`,
    { headers },
  );
  const client = yield* HttpClient.HttpClient;
  // A body of known length keeps it: Effect's fetch client drops the header,
  // and a stream without one goes chunked, which S3 refuses on a PUT.
  const length = hasBody ? request.headers["content-length"] : undefined;
  // The `fetch` the client would call: one provided, or the global one now.
  const provided = Context.getOrUndefined(yield* Effect.context<never>(), FetchHttpClient.Fetch);
  const answered = yield* client
    .execute(
      hasBody
        ? HttpClientRequest.bodyStream(outgoing, request.stream, {
            contentType: headers["content-type"],
          })
        : outgoing,
    )
    .pipe(
      // A redirect is the sandbox's to follow, through the gateway again.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      (effect) =>
        length === undefined
          ? effect
          : Effect.provideService(effect, FetchHttpClient.Fetch, ((input, init) => {
              const headers = new Headers(init?.headers);
              headers.set("content-length", length);
              return (provided ?? globalThis.fetch)(input, {
                ...init,
                headers,
                body: withLength(init?.body, Number(length)),
              });
            }) as typeof globalThis.fetch),
      Effect.exit,
    );
  if (!Exit.isSuccess(answered)) return text(String(Cause.squash(answered.cause)), 502);
  const back: Record<string, string> = { ...answered.value.headers };
  for (const name of HOP) delete back[name];
  return HttpServerResponse.stream(answered.value.stream, {
    status: answered.value.status,
    headers: back,
  });
});

/**
 * A sandbox's program as its gateway: the `fetch` of a host that serves
 * HTTP. It is built with the services the host gives its programs, which the
 * program's Construction may use (a file system, its cloud's credentials).
 *
 * ```ts
 * Effect.gen(function* () {
 *   return { fetch: yield* serve(program) };
 * });
 * ```
 */
export const serve = Effect.fnUntraced(function* (
  entrypoint: unknown,
  options?: {
    /**
     * The gateway's environment: the values the program's bindings bound at
     * deploy. Defaults to the process's.
     */
    readonly env?: Record<string, unknown>;
    /** How the gateway's own host mints OIDC tokens, for bindings that federate. */
    readonly oidcToken?: BaseRuntimeContext["oidcToken"];
    /**
     * Begin a call's answer before reading its arguments, for a host whose
     * proxy holds a large request body until the answer begins (Fly's).
     * Never behind a proxy that stops passing the body once it does (an AWS
     * load balancer).
     */
    readonly answerEarly?: boolean;
  },
) {
  const host = yield* Effect.context<never>();
  // A platform whose environment is an object of bindings (a Worker's) hands
  // it in; a process host's is already the process environment.
  const env = options?.env;
  // What this instance's Construction builds for the sandbox.
  const held = yield* makeHeld;
  // The services Construction built, once it has. A Construction that
  // failed leaves nothing here, so the next request runs it again.
  const built = yield* Ref.make<Context.Context<never> | undefined>(undefined);
  const building = yield* Semaphore.make(1);

  const construct = Effect.suspend(() => {
    // Bindings and the runtime's ConfigProvider read the process environment.
    for (const [key, value] of Object.entries(env ?? {})) {
      // oxlint-disable-next-line node/no-process-env, effecttsgo/process-env-in-effect -- bootstrap: fills the environment the runtime's ConfigProvider reads
      if (typeof value === "string") process.env[key] = value;
    }
    const layer = entrypointLayer(entrypoint).pipe(
      Layer.provideMerge(stackFromEnv),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(Layer.succeedContext(host)),
      Layer.provideMerge(Layer.succeed(ConfigProvider.ConfigProvider, runtimeConfigProvider())),
      Layer.provideMerge(Layer.succeed(Held, held)),
      Layer.provideMerge(Layer.succeed(Identity, options?.oidcToken)),
    ) as unknown as Layer.Layer<never>;
    // The scope lives as long as the gateway instance.
    return Effect.flatMap(Scope.make(), (scope) => Layer.buildWithScope(layer, scope));
  });

  /** The program's Construction, run once however many requests arrive first. */
  const constructed = Semaphore.withPermit(building)(
    Effect.gen(function* () {
      const ready = yield* Ref.get(built);
      if (ready !== undefined) return ready;
      const context = yield* construct;
      yield* Ref.set(built, context);
      return context;
    }),
  );

  const answer = Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://gateway");
    // A load balancer's health check carries no token and learns nothing.
    if (request.method === "GET" && url.pathname === "/") return HttpServerResponse.text("ok");
    const expected =
      env !== undefined
        ? unpackEnvValue<unknown>(env[TOKEN_KEY] as string | undefined)
        : yield* readEnvValue<unknown>(TOKEN_KEY);
    const secret = Redacted.isRedacted(expected)
      ? String(Redacted.value(expected))
      : typeof expected === "string"
        ? expected
        : "";
    const presented = request.headers[TOKEN_HEADER];
    if (secret === "" || presented === undefined) return text("forbidden", 403);
    // The gateway's own token opens everything it holds. A token it made
    // for one origin opens that origin, until it expires.
    let granted: string | undefined;
    if (!sameSecret(presented, secret)) {
      granted = url.pathname.startsWith(PROXY_PATH)
        ? yield* originOf(secret, presented)
        : undefined;
      if (granted === undefined) return text("forbidden", 403);
    }
    // Each call runs knowing the request it answers.
    const services = Context.add(yield* constructed, Serving, {
      url: publicUrl(request),
      token: (origin) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          originToken(secret, origin, now + Duration.toMillis(ORIGIN_TOKEN_TTL)),
        ),
    });
    if (url.pathname.startsWith(PROXY_PATH)) {
      return yield* forward(request, url, held, granted).pipe(
        // Forwarded with the client Construction built.
        Effect.provideContext(services as Context.Context<HttpClient.HttpClient>),
      );
    }
    // The client is at the binding's key; what is called on it follows.
    const [key = "", ...path] = url.pathname.slice(1).split("/").map(decodeURIComponent);
    const kept = yield* held.client(key);
    if (Option.isNone(kept)) return text(`the gateway holds no binding ${key}`, 404);
    let target: any = kept.value;
    let owner: unknown;
    for (const name of path) {
      // A name like `constructor` or `__proto__` must not reach a prototype.
      if (target === null || target === undefined || !Object.hasOwn(target, name)) {
        return text(`${key} has no ${path.join(".")}`, 404);
      }
      owner = target;
      target = target[name];
    }
    // A call sends its arguments; a member that is read sends none. The
    // binding's own services were resolved when it was built; what is left
    // is what the gateway's Construction provides.
    const response = yield* answerFramed(
      request.method === "GET"
        ? Effect.succeed(target)
        : Effect.map(
            // Arguments that can't be read are the gateway's failure, not the binding's.
            Effect.orDie(decodeFramedRequest(request)),
            (args) => Reflect.apply(target, owner, args),
          ),
      { early: options?.answerEarly },
    ).pipe(Effect.provideContext(services));
    // A streamed body is read after this returns, with the call's services.
    return withServices(response, services);
  });

  // A failure answers with its cause, so the sandbox's defect names it.
  return answer.pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(text(`the gateway failed: ${String(Cause.squash(cause))}`, 500)),
    ),
    // A request is answered with the host's services, as Construction is.
    Effect.provideContext(host),
  );
});
