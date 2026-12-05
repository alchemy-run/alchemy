// A gateway carries the calls of any binding, so the errors and services of
// what it forwards are not known here.
/** @effect-diagnostics anyUnknownInErrorContext:off */

/**
 * A sandbox's gateway: where its bindings run, holding the credentials the
 * sandbox must never see.
 *
 * The sandbox's program is not written for it. Its Construction runs in
 * three places, and each binding does something different in each:
 *
 * 1. **At deploy**, bindings attach to the gateway instead of the sandbox
 *    (`Binding.Host`), and what they bind is stored on the gateway. The
 *    sandbox gets the plain values and none of the `Redacted` ones.
 * 2. **Inside the gateway**, bindings are built as on any host, and each
 *    client is kept under the binding's key.
 * 3. **Inside a sandbox**, a binding is not built: the program gets a client
 *    that calls the one the gateway kept.
 *
 * This module is the part every host shares. A host Layer
 * (`Cloudflare.Workers.SandboxGateway`, …) declares the gateway's resource
 * and installs it on the sandbox with {@link make}; the resource's program
 * is the host's own, serving `Gateway/Serve.ts`.
 */
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import { Building, Host, type Deployed, type Installed } from "./Gateway/Host.ts";
import * as Output from "./Output.ts";
import {
  asEffectOrStream,
  decodeFramedResponse,
  decodeRpcResult,
  framedRequestBody,
  isRpcDefect,
} from "./Rpc.ts";
import { RuntimeContext, unpackEnvValue, type BaseRuntimeContext } from "./RuntimeContext.ts";
import { Self } from "./Self.ts";
import { wrapClientInvocations } from "./Util/ClientInvocations.ts";

export {
  Host,
  installed,
  makeHost,
  ProgramConfig,
  SecretInSandbox,
  type Deployed,
  type Installed,
  type SandboxOptions,
} from "./Gateway/Host.ts";

/** The gateway of the sandbox a Layer is provided on. */
export class Gateway extends Context.Service<
  Gateway,
  {
    /** The gateway's URL, as the sandbox reaches it. */
    readonly url: Effect.Effect<string | undefined>;
    /**
     * The token that proves a request came from this sandbox. `undefined`
     * where the sandbox's platform adds it to requests as they leave.
     */
    readonly token: Effect.Effect<Redacted.Redacted<string> | undefined>;
  }
>()("Alchemy.Gateway") {}

/** The header a sandbox proves itself to its gateway with. */
export const TOKEN_HEADER = "x-alchemy-gateway-token";
/** Where the gateway reads the token it expects. */
export const TOKEN_KEY = "ALCHEMY_GATEWAY_TOKEN";
/** Where a sandbox reads its gateway's URL and its token. */
export const SANDBOX_URL_KEY = "ALCHEMY_GATEWAY_URL";
export const SANDBOX_TOKEN_KEY = "ALCHEMY_GATEWAY_SANDBOX_TOKEN";

/** An HTTP origin and the headers that authenticate a request to it. */
export interface Origin {
  /** The base URL, without a trailing slash. */
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The requests a gateway forwards to the origin: `path` is what follows
   * the origin's URL, without a leading slash. Without it, every request
   * is forwarded.
   */
  readonly allow?: (request: {
    readonly method: string;
    readonly path: string;
    readonly search: string;
  }) => boolean;
}

/** The path a gateway serves its origins under. */
export const PROXY_PATH = "/~proxy/";

/**
 * What one instance of a gateway holds for its sandbox: the clients its
 * Construction built, and the origins it forwards to, each in a `Ref`. The
 * gateway's entry makes one with {@link makeHeld} and provides it to the
 * program's Construction, which fills it; the entry then answers from it.
 */
export class Held extends Context.Service<
  Held,
  {
    /** Keep a binding's client under its key, for the sandbox to call. */
    readonly keep: (key: string, client: unknown) => Effect.Effect<void>;
    /** Forward requests under `id` to `upstream`. */
    readonly forward: (id: string, upstream: Effect.Effect<Origin, unknown>) => Effect.Effect<void>;
    /** The client kept under `key`. */
    readonly client: (key: string) => Effect.Effect<Option.Option<unknown>>;
    /** The origin requests under `id` are forwarded to. */
    readonly origin: (id: string) => Effect.Effect<Option.Option<Effect.Effect<Origin, unknown>>>;
  }
>()("Alchemy.Gateway.Held") {}

/** An empty {@link Held}, for one instance of a gateway. */
export const makeHeld: Effect.Effect<Held["Service"]> = Effect.gen(function* () {
  const clients = yield* Ref.make<ReadonlyMap<string, unknown>>(new Map());
  const origins = yield* Ref.make<ReadonlyMap<string, Effect.Effect<Origin, unknown>>>(new Map());
  return {
    keep: (key, client) => Ref.update(clients, (kept) => new Map(kept).set(key, client)),
    forward: (id, upstream) => Ref.update(origins, (kept) => new Map(kept).set(id, upstream)),
    client: (key) =>
      Effect.map(Ref.get(clients), (kept) =>
        kept.has(key) ? Option.some(kept.get(key)) : Option.none(),
      ),
    origin: (id) => Effect.map(Ref.get(origins), (kept) => Option.fromNullishOr(kept.get(id))),
  };
});

/**
 * The request a gateway is answering: its own URL as the sandbox reached
 * it, and how it makes a token that opens one of its origins. Provided
 * around each call the gateway runs.
 */
export const Serving: Context.Reference<
  { readonly url: string; readonly token: (origin: string) => Effect.Effect<string> } | undefined
> = Context.Reference("Alchemy.Gateway.Serving", {
  defaultValue: ():
    | { readonly url: string; readonly token: (origin: string) => Effect.Effect<string> }
    | undefined => undefined,
});

/** How long a token for one origin is accepted after it is made. */
export const ORIGIN_TOKEN_TTL = Duration.minutes(15);

/**
 * An origin for something that speaks HTTP by itself: a CLI (`git`), an SDK
 * the binding does not wrap. Yield it where the binding is built; what it
 * gives is the origin, which the binding's client returns.
 *
 * On an ordinary host it is `upstream`: the real URL and its credential. In
 * a sandbox's gateway it is the gateway's own URL and a token, and the
 * gateway forwards requests under it to `upstream` with the real
 * credential. The sandbox only ever sees the second form.
 *
 * The token is made for each read (a JWT, see `Gateway/Token.ts`), opens
 * this origin alone, and stops working after {@link ORIGIN_TOKEN_TTL}: read
 * the origin again for each command that uses it.
 */
export const proxy = <E>(
  id: string,
  upstream: Effect.Effect<Origin, E>,
): Effect.Effect<Effect.Effect<Origin, E>> => {
  if (!globalThis.__ALCHEMY_GATEWAY__) return Effect.succeed(upstream);
  return Effect.gen(function* () {
    // Registered while the binding is constructed, so every instance of the
    // gateway forwards it, whichever one answered the sandbox's first call.
    const held = yield* Effect.serviceOption(Held);
    if (Option.isSome(held)) yield* held.value.forward(id, upstream);
    return Effect.gen(function* () {
      const serving = yield* Serving;
      if (serving === undefined) {
        return yield* Effect.die(
          new GatewayError({ binding: id, cause: "read outside a request" }),
        );
      }
      return {
        url: `${serving.url}${PROXY_PATH}${encodeURIComponent(id)}`,
        headers: { [TOKEN_HEADER]: yield* serving.token(id) },
      };
    });
  });
};

/** The sandbox program a gateway runs: the sandbox's own `main` and export. */
const programOf = (sandbox: unknown) => {
  const props = (sandbox as { Props?: { main?: string; handler?: string } }).Props ?? {};
  return {
    // A URL (`import.meta.url`), an absolute path, or a path relative to the
    // project (a Worker's `main` is stored that way).
    main: props.main?.startsWith("file:")
      ? new URL(props.main).pathname
      : props.main === undefined || props.main.startsWith("/")
        ? (props.main ?? "")
        : `${process.cwd()}/${props.main}`,
    handler: props.handler ?? "default",
  };
};

const PROGRAM = "virtual:alchemy-gateway-program";

/**
 * A bundler plugin for a gateway host's entry: resolves its
 * `virtual:alchemy-gateway-program` import to the sandbox's program.
 */
export const programPlugin = (sandbox: unknown) => {
  const { main, handler } = programOf(sandbox);
  return {
    name: "alchemy:gateway-program",
    // This bundle is the gateway's: the code guarded by the flag ships here,
    // and is removed from every other bundle (see `Bundle.ts`).
    options: (options: { transform?: { define?: Record<string, string> } }) => ({
      ...options,
      transform: {
        ...options.transform,
        define: { ...options.transform?.define, "globalThis.__ALCHEMY_GATEWAY__": "true" },
      },
    }),
    resolveId: (id: string) => (id === PROGRAM ? `\0${PROGRAM}` : null),
    load: (id: string) =>
      id === `\0${PROGRAM}`
        ? `export { ${handler} as default } from ${JSON.stringify(main)};`
        : null,
  };
};

/**
 * The logical id of a sandbox's gateway. Bindings name what they create
 * after their host, so it is unique to the sandbox.
 */
export const gatewayId = (sandboxId: string) => `${sandboxId}Gateway`;

/**
 * The body of a gateway host Layer. `deploy` runs at deploy only and
 * declares the gateway; in the gateway and in a sandbox it is skipped.
 */
export const make = <R>(
  deploy: Effect.Effect<Deployed, never, R>,
  options: {
    /** The gateway's resource type, as bindings see their host. */
    readonly type: string;
    /**
     * How this sandbox reaches the gateway, when not over the public
     * internet (a Worker calls a Worker through a service binding). Read on
     * each call; `undefined` uses the ambient `HttpClient`.
     */
    readonly client?: Effect.Effect<HttpClient.HttpClient | undefined>;
  },
) =>
  Effect.gen(function* () {
    // Every platform provides its Construction a RuntimeContext and a Host.
    const sandbox = yield* RuntimeContext as unknown as Effect.Effect<BaseRuntimeContext>;
    const provided = yield* Effect.serviceOption(Host);
    if (Option.isNone(provided)) {
      return yield* Effect.die(
        new GatewayError({
          binding: sandbox.id,
          cause: "a gateway Layer is built in a host's program",
        }),
      );
    }
    const host = provided.value;
    const client = yield* HttpClient.HttpClient;
    const install = (gateway: Installed) => Ref.update(host.state, (was) => ({ ...was, gateway }));

    if (!globalThis.__ALCHEMY_RUNTIME__) {
      const deployed = yield* deploy;
      // What the sandbox is given to reach its gateway stays on the sandbox.
      const onSandbox = Effect.provideService(Building, {
        id: "Gateway",
        onHost: true,
        trusted: true,
      });
      const url = yield* Output.named(deployed.url, SANDBOX_URL_KEY).asEffect().pipe(onSandbox);
      // A platform that sets the token at the sandbox's boundary keeps it out
      // of the sandbox, which then has none to send.
      const injected = host.sandbox?.egress === true;
      if (injected) {
        const self = (yield* Self) as unknown as {
          bind: (id: string, data: unknown) => Effect.Effect<void>;
        };
        yield* self.bind("Gateway", { gateway: { url: deployed.url, token: deployed.token } });
      }
      const token = injected
        ? Effect.succeed(undefined)
        : yield* Output.named(deployed.token, SANDBOX_TOKEN_KEY).asEffect().pipe(onSandbox);
      yield* install({ in: "deploy", self: deployed.self, set: deployed.set });
      // A Layer built before this one already bound its values onto the
      // sandbox: they move to the gateway now.
      for (const key of (yield* Ref.get(host.state)).bound.keys()) yield* host.place(key);
      return { url, token };
    }

    // What the platform gave the sandbox to reach its gateway.
    const url = sandbox.get<string>(SANDBOX_URL_KEY);
    const token = sandbox.get<Redacted.Redacted<string>>(SANDBOX_TOKEN_KEY);
    if (globalThis.__ALCHEMY_GATEWAY__) {
      // What this instance holds: its entry made it, and answers from it.
      const held = yield* Effect.serviceOption(Held);
      if (Option.isNone(held)) {
        return yield* Effect.die(
          new GatewayError({
            binding: sandbox.id,
            cause: "a gateway's entry provides Gateway.Held",
          }),
        );
      }
      // The program is the sandbox's, so its context reads the sandbox
      // platform's environment (a Worker's bindings, …). Here the values are
      // the gateway's, which its entry put in the process environment.
      sandbox.get = <T>(key: string) =>
        // oxlint-disable-next-line effecttsgo/process-env-in-effect -- bound values are read raw, never through Config (see unpackEnvValue)
        Effect.sync(() => unpackEnvValue<T>(process.env[key]) as T);
      yield* install({
        in: "gateway",
        self: { Type: options.type, LogicalId: gatewayId(sandbox.id) },
        keep: held.value.keep,
      });
    } else {
      yield* install({
        in: "sandbox",
        call: caller({
          url,
          token,
          client: Effect.map(options.client ?? Effect.succeed(undefined), (own) => own ?? client),
        }),
      });
    }
    return { url, token };
  });

/**
 * How a sandbox calls its gateway: the client is at the binding's key, and
 * what is called on it follows. A call (`args`) sends its arguments; a
 * member that is read sends none. Requests and responses are `Rpc.ts`'s.
 */
const caller =
  (gateway: {
    readonly url: Effect.Effect<string | undefined>;
    readonly token: Effect.Effect<Redacted.Redacted<string> | undefined>;
    readonly client: Effect.Effect<HttpClient.HttpClient>;
  }): Call =>
  (key, path, args) =>
    Effect.gen(function* () {
      const url = yield* gateway.url;
      if (url === undefined) {
        return yield* Effect.die(
          new GatewayError({ binding: key, cause: "the sandbox was not given its gateway's URL" }),
        );
      }
      const token = yield* gateway.token;
      const target = [key, ...path].map(encodeURIComponent).join("/");
      const address = `${url.replace(/\/+$/, "")}/${target}`;
      const request =
        args === undefined
          ? HttpClientRequest.get(address)
          : HttpClientRequest.post(address).pipe(framedRequestBody(args));
      const response = yield* request.pipe(
        token === undefined
          ? (request) => request
          : HttpClientRequest.setHeader(TOKEN_HEADER, Redacted.value(token)),
        (yield* gateway.client).execute,
        // A gateway's hostname can take a few seconds to answer after
        // a deploy. A transport failure never reached the binding,
        // so sending the call again cannot run it twice.
        Effect.retry({
          while: (error) => error.reason._tag === "TransportError",
          schedule: Schedule.exponential("250 millis"),
          times: 6,
        }),
        unreachable(key),
      );
      if (response.status !== 200) {
        return yield* Effect.die(
          new GatewayError({
            binding: key,
            cause: `HTTP ${response.status}: ${yield* Effect.orElseSucceed(response.text, () => "")}`,
          }),
        );
      }
      // The binding's own failure is the call's; anything else is the gateway's.
      const value = yield* decodeFramedResponse(response).pipe(unreachable(key));
      // The call died in the gateway after its answer began.
      if (isRpcDefect(value)) {
        return yield* Effect.die(new GatewayError({ binding: key, cause: value.message }));
      }
      return yield* decodeRpcResult(value);
    });

/** The gateway could not be reached, or holds no such binding. */
export class GatewayError extends Data.TaggedError("GatewayError")<{
  readonly binding: string;
  readonly cause: unknown;
}> {}

/**
 * The gateway is part of the binding: failing to reach it is a defect, not
 * one of the binding's own errors.
 */
const unreachable =
  (binding: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, never, R> =>
    Effect.catch(effect, (cause) => Effect.die(new GatewayError({ binding, cause })));

/** Names one `Binding(...args)` call the same way in every phase. */
const keyOf = (id: string, args: ReadonlyArray<unknown>) =>
  `${id}(${args
    .map((arg, index) => {
      const logicalId = (arg as { LogicalId?: unknown } | undefined)?.LogicalId;
      if (typeof logicalId === "string") return logicalId;
      try {
        return JSON.stringify(arg) ?? String(index);
      } catch {
        return String(index);
      }
    })
    .join(",")})`;

/**
 * Called by `Binding.Service` around a binding's Construction. Without a
 * gateway it is `build(...args)`.
 */
export const bind = <A, E, R>(
  id: string,
  args: ReadonlyArray<unknown>,
  build: (...args: any[]) => Effect.Effect<A, E, R>,
  /** The binding configures its own host (a mount) and holds no credential. */
  local: boolean,
  /**
   * Holds a client, or one call of a client the gateway holds, to the plan's
   * policy (see `CapabilityGraph.guardClient`). A stand-in is an Effect and a
   * function at once, so each of its calls is held rather than the stand-in.
   */
  hold: (client: unknown) => Effect.Effect<unknown> = Effect.succeed,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const host = Option.getOrUndefined(yield* Effect.serviceOption(Host));
    const state = host === undefined ? undefined : yield* Ref.get(host.state);
    const gateway = state?.gateway;
    // Kept on the host whatever its gateway, as is everything such a binding
    // builds: what it binds stays there.
    const outer = Option.getOrUndefined(yield* Effect.serviceOption(Building));
    const pinned = local || outer?.onHost === true || state?.scope?.has(id) === false;
    const onHost = pinned || gateway === undefined;
    const built = Effect.suspend(() => build(...args)).pipe(
      Effect.provideService(Building, { id, onHost: pinned, trusted: local }),
    );
    const held = (client: A) => hold(client) as Effect.Effect<A>;
    // At deploy everything the binding binds, `Config` included, is the gateway's.
    if (onHost || gateway.in === "deploy") return yield* Effect.flatMap(built, held);
    const key = keyOf(id, args);
    if (gateway.in === "gateway") {
      return yield* built.pipe(
        Effect.tap((client) => gateway.keep(key, client)),
        Effect.flatMap(held),
      );
    }
    const direct = state?.direct?.(id);
    if (direct !== undefined) {
      // Built here after all: its calls leave the sandbox themselves.
      return yield* (
        built.pipe(
          Effect.provide(direct),
          Effect.map((client) => wrapClientInvocations(client, direct) as A),
        ) as Effect.Effect<A, E, R>
      ).pipe(Effect.flatMap(held));
    }
    const call: Call = (key, path, args) =>
      Effect.flatten(
        hold(gateway.call(key, path, args)) as Effect.Effect<Effect.Effect<unknown, unknown>>,
      );
    return remoteClient(call, key, []) as A;
  });

/**
 * Lets a sandbox's bindings keep their credentials in the sandbox, where
 * the code it runs can read them. Without it, and without a gateway, a
 * binding that binds a secret into a sandbox fails the deploy.
 *
 * Provide it only for a sandbox that runs your own code.
 */
export const Unprotected: Layer.Layer<never> = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* Effect.serviceOption(Host);
    if (Option.isNone(host)) return;
    yield* Ref.update(host.value.state, (was) => ({ ...was, unprotected: true }));
  }),
);

/**
 * Limits a host's gateway to the bindings named: every other binding of
 * the host is built on the host, as without a gateway. Use it on a trusted
 * host that hands the gateway to sandboxes it creates: the named bindings
 * are what those sandboxes may use, and the host keeps its own.
 */
export const only = (
  ...bindings: ReadonlyArray<{ readonly key: string }>
): Layer.Layer<never, never, Gateway> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      // The gateway is installed on the host before this Layer is built.
      yield* Gateway;
      const host = yield* Effect.serviceOption(Host);
      if (Option.isNone(host)) return;
      const scope = new Set(bindings.map((binding) => binding.key));
      yield* Ref.update(host.value.state, (was) => ({ ...was, scope }));
      // What a binding that stays on the host bound before this Layer was
      // built goes back to the host.
      for (const [key, { by }] of (yield* Ref.get(host.value.state)).bound) {
        if (by !== undefined && !scope.has(by)) yield* host.value.place(key);
      }
    }),
  );

type Call = (
  key: string,
  path: ReadonlyArray<string>,
  args: ReadonlyArray<unknown> | undefined,
) => Effect.Effect<unknown, unknown>;

/**
 * A stand-in for a client the gateway holds. Calling it, calling a method
 * on it, or yielding one of its Effect members runs the same thing there.
 */
const remoteClient = (call: Call, key: string, path: ReadonlyArray<string>): unknown => {
  const read = call(key, path, undefined);
  // Effect's protocol is answered by `read` itself: its methods are bound to
  // it, so `yield*` and `pipe` run the call and never see this stand-in.
  const protocol = (prop: string | symbol) => {
    const member = Reflect.get(read, prop, read);
    return typeof member === "function" ? member.bind(read) : member;
  };
  return new Proxy((..._args: unknown[]) => undefined, {
    // A method's result may be a `Stream`: what a call returns is both.
    apply: (_target, _self, args) => asEffectOrStream(call(key, path, args)),
    has: (_target, prop) => Reflect.has(read, prop),
    get: (_target, prop) =>
      // Not a thenable: `await` and Promise resolution must not call it.
      prop === "then"
        ? undefined
        : typeof prop === "symbol" || Reflect.has(read, prop)
          ? protocol(prop)
          : remoteClient(call, key, [...path, prop]),
  });
};
