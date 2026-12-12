import {
  Credentials,
  CredentialsFromEnv,
  makeClientCredentials,
} from "@distilled.cloud/auth0/Credentials";
import type { Auth0OpContext } from "@distilled.cloud/auth0/Protocol";
import {
  Retry,
  type Options as RetryOptions,
  transientOptions,
} from "@distilled.cloud/auth0/Retry";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { Client } from "./Client.ts";
import { ClientGrant } from "./ClientGrant.ts";

/**
 * How an Auth0 binding reaches the Management API from its host.
 *
 * Auth0 authorizes a Machine to Machine application with a client grant on
 * the Management API, whose scopes are per object type and tenant-wide
 * (`read:organizations` reads every organization). So {@link Bind} gives
 * each host its own identity:
 *
 * - one Alchemy-managed `Auth0.Client` (`<host>Auth0Identity`, a
 *   `non_interactive` application with only the `client_credentials` grant);
 * - one `Auth0.ClientGrant` on the Management API
 *   (`<host>Auth0IdentityGrant`) whose scopes are the union of what the
 *   host's bindings ask for. Every binding on the host binds its scopes onto
 *   that one grant, so ten bindings still make one application and one grant;
 * - the application's credentials bound into the host's env:
 *   `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` and `AUTH0_CLIENT_SECRET` (kept
 *   `Redacted`, so it deploys as a secret: an Action secret, a Worker
 *   secret, an encrypted Lambda variable).
 *
 * At runtime {@link withCredentials} exchanges them for a Management API
 * token once and caches it until shortly before it expires, per host
 * instance. Auth0 plans cap the Machine to Machine tokens a tenant issues
 * per month, so a binding never requests a token per call.
 *
 * There is no keyless path. Auth0's workload identity federation (a Client
 * that trusts a host's signed OIDC token) is Early Access, and the Management
 * API refuses it on tenants without it (`GET /workload-identity-issuers` →
 * 403 `insufficient_scope`); Auth0 Actions issue no identity token at all.
 * The key is created per host, so revoking one host's access (destroying
 * it) leaves every other host's.
 *
 * With no host (a script, a plan-time `execute`) nothing is bound and calls
 * use the deployer's credentials. In a host bundle `Bind` is a no-op, so the
 * identity resources drop out.
 *
 * Import it as a namespace. A binding resolves its operation with
 * {@link withCredentials} and gets its `bind` from {@link Bind} when its layer
 * is built, then binds behind its own `__ALCHEMY_RUNTIME__` guard:
 *
 * ```ts
 * Effect.gen(function* () {
 *   const getOrganization = yield* Auth0Bindings.withCredentials(auth0.getOrganization);
 *   const bind = yield* Auth0Bindings.Bind;
 *   return Effect.fn(function* (organization: Organization) {
 *     if (!globalThis.__ALCHEMY_RUNTIME__) {
 *       yield* bind`Auth0.GetOrganization(${organization})`({ scopes: ["read:organizations"] });
 *     }
 *     const id = yield* organization.organizationId;
 *     return () => Effect.flatMap(id, (id) => getOrganization({ id }));
 *   });
 * })
 * ```
 */
export const CREDENTIALS_ENV = {
  domain: "AUTH0_DOMAIN",
  clientId: "AUTH0_CLIENT_ID",
  clientSecret: "AUTH0_CLIENT_SECRET",
} as const;

/** What an Auth0 binding attaches to its host. */
export interface HostBinding {
  /**
   * Management API scopes the host's identity needs, e.g.
   * `read:organizations`. Merged with every other binding's on the host's
   * one grant.
   */
  readonly scopes?: ReadonlyArray<string>;
  /** Env vars the binding reads at runtime. */
  readonly env?: Record<string, unknown>;
  /**
   * Connections to enable the host's application on: Auth0 creates a user
   * in a connection only through an application the connection is enabled
   * for (`Auth0.CreateUser`).
   */
  readonly enableOn?: ReadonlyArray<unknown>;
  /**
   * APIs the host's application requests client-credentials tokens for
   * (`Auth0.GetAccessToken`): each gets its own client grant from the
   * host's application, holding the union of the `scopes` the host's
   * bindings ask for on that API. The application is created even when no
   * binding needs a Management API scope.
   */
  readonly apiGrants?: ReadonlyArray<ApiGrant>;
  /**
   * Bind `AUTH0_DOMAIN`, the tenant the deploy reaches, even when the
   * binding needs no application (`Auth0.VerifyAccessToken`,
   * `Auth0.GetUserInfo` call only the tenant's public endpoints).
   */
  readonly tenantDomain?: boolean;
}

/** A client grant {@link HostBinding.apiGrants} asks for on one API. */
export interface ApiGrant {
  /** The API (an `Auth0.ResourceServer`): its `identifier` is the grant's audience. */
  readonly api: ResourceLike & { readonly identifier: Output.Output<string, never> };
  /** Scopes of the API the host's application may request. */
  readonly scopes: ReadonlyArray<string>;
}

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data?: HostBinding) => Effect.Effect<void>;

type BindTarget = {
  bind: (...args: unknown[]) => (data: unknown) => Effect.Effect<void>;
};

/** Label a binding `Allow(<host>, <label>)`, as `host.bind` records it. */
const allow = (label: TemplateStringsArray): TemplateStringsArray => {
  const strings = ["Allow(", `, ${label[0]}`, ...label.slice(1)];
  strings[strings.length - 1] += ")";
  return Object.assign(strings, { raw: strings }) as unknown as TemplateStringsArray;
};

/**
 * The `bind` for a binding's layer: yield it while the layer is built, then
 * call it from the returned function behind a literal
 * `if (!globalThis.__ALCHEMY_RUNTIME__)` so the bundler drops it. On a host
 * it ensures the host's Machine to Machine application and its Management
 * API grant, binds `data.scopes` onto the grant (and `data.apiGrants` onto
 * one grant per other API), and binds the application's credentials (and
 * `data.env`) into the host's env; with no host it does nothing.
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // Bindings only bind at deploy, so a host bundle captures nothing here
  // and drops the identity resources.
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  const IdentityClient = yield* Client;
  const IdentityGrant = yield* ClientGrant;
  return (label: TemplateStringsArray, ...args: unknown[]) =>
    Effect.fn(function* (data: HostBinding = {}) {
      const host = yield* Binding.Host;
      if (host === undefined) return;
      const runtime = yield* CurrentRuntimeContext;
      if (runtime === undefined) return;

      const managementScopes = data.scopes ?? [];
      const apiGrants = data.apiGrants ?? [];
      if (managementScopes.length > 0 || apiGrants.length > 0) {
        // Declared again by every binding on the host: the same logical id
        // resolves to the first declaration, so the host has one of each.
        const client = yield* IdentityClient(`${host.LogicalId}Auth0Identity`, {
          description: `Alchemy: Management API access for ${host.LogicalId}`.slice(0, 140),
          appType: "non_interactive",
          grantTypes: ["client_credentials"],
        });
        if (managementScopes.length > 0) {
          const grant = yield* IdentityGrant(`${host.LogicalId}Auth0IdentityGrant`, {
            clientId: client.clientId,
            audience: Output.interpolate`https://${client.domain}/api/v2/`,
          });
          // Each binding adds its scopes; the grant holds their union.
          yield* (grant as unknown as BindTarget).bind(
            allow(label),
            host,
            ...args,
          )({ scope: [...managementScopes] });
        }
        for (const apiGrant of apiGrants) {
          // One grant per API, shared by every binding on the host that
          // requests tokens for it.
          const grant = yield* IdentityGrant(
            `${host.LogicalId}Auth0IdentityGrant${apiGrant.api.LogicalId}`,
            { clientId: client.clientId, audience: apiGrant.api.identifier },
          );
          yield* (grant as unknown as BindTarget).bind(
            allow(label),
            host,
            ...args,
          )({ scope: [...apiGrant.scopes] });
        }
        for (const connection of data.enableOn ?? []) {
          yield* (connection as BindTarget).bind(
            allow(label),
            host,
            ...args,
          )({ enabledClients: [client.clientId] });
        }
        yield* runtime.set(CREDENTIALS_ENV.domain, client.domain);
        yield* runtime.set(CREDENTIALS_ENV.clientId, client.clientId);
        yield* runtime.set(CREDENTIALS_ENV.clientSecret, client.clientSecret);
      } else if (data.tenantDomain) {
        // No application: the domain is the deploy's own tenant.
        const credentials = yield* Effect.serviceOption(Credentials);
        if (Option.isSome(credentials)) {
          // The providers resolve the same credentials, so a deploy that
          // gets here can resolve them.
          const config = yield* credentials.value.pipe(Effect.orDie);
          const domain = config.domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
          yield* runtime.set(CREDENTIALS_ENV.domain, Output.literal(domain));
        }
      }
      for (const [name, value] of Object.entries(data.env ?? {})) {
        yield* runtime.set(name, Output.isOutput(value) ? value : Output.literal(value));
      }
    });
});

/**
 * A `Credentials` that resolves `CredentialsFromEnv` on first use, so a
 * layer built without credentials fails when a call is made, not when it
 * is built (a sandbox gateway builds bindings it never serves).
 */
const lazyCredentialsFromEnv = Effect.fn(function* (http: HttpClient.HttpClient) {
  const resolve = yield* Effect.cached(
    CredentialsFromEnv.pipe(
      Layer.build,
      Effect.map((context) => Context.get(context, Credentials)),
      Effect.scoped,
      Effect.provideService(HttpClient.HttpClient, http),
      // Not alchemy's `CredentialsUnavailable`: it would pull the CLI's
      // profile machinery into every host bundle.
      Effect.orDie,
    ),
  );
  return Effect.flatMap(resolve, (credentials) => credentials);
});

/**
 * How a binding's calls retry when the caller provides no policy (a host at
 * runtime). The Management API limits a whole tenant with one token bucket
 * (429 "Global limit has been reached", `Retry-After: 1`), refilled within a
 * second, so a throttled call waits at least that long; distilled's default
 * gives up after two short retries. Six retries end within about 12 seconds,
 * inside an Action's 20-second limit.
 */
const runtimeRetry: RetryOptions = {
  while: transientOptions.while,
  backoff: {
    baseMs: 250,
    factor: 2,
    capMs: 2_000,
    minThrottleMs: 1_000,
    jitterMs: 500,
    maxRetries: 6,
    serverHint: true,
  },
};

/**
 * The credentials and HTTP client distilled operations run with on this
 * host: the application {@link Bind} bound into the host, else the
 * deployer's.
 */
const operationContext = Effect.gen(function* () {
  const ambientHttp = yield* Effect.serviceOption(HttpClient.HttpClient);
  const http = Option.isSome(ambientHttp)
    ? ambientHttp.value
    : yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
  const runtime = yield* CurrentRuntimeContext;
  if (globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined) {
    const domain = yield* runtime.get<string>(CREDENTIALS_ENV.domain);
    const clientId = yield* runtime.get<string>(CREDENTIALS_ENV.clientId);
    const clientSecret = yield* runtime.get<string | Redacted.Redacted<string>>(
      CREDENTIALS_ENV.clientSecret,
    );
    if (domain !== undefined && clientId !== undefined && clientSecret !== undefined) {
      // One token cache per host instance: the token is requested on the
      // first call and reused until 60 seconds before it expires.
      const made = yield* makeClientCredentials({
        domain,
        clientId,
        clientSecret: Redacted.isRedacted(clientSecret)
          ? clientSecret
          : Redacted.make(clientSecret),
      }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.result);
      const credentials = Result.isSuccess(made)
        ? made.success
        : // A domain that is not a host name: fail the calls, not the host's init.
          Effect.die(made.failure);
      return Context.make(Credentials, credentials).pipe(
        Context.add(HttpClient.HttpClient, http),
        Context.add(Retry, runtimeRetry),
      );
    }
  }
  // No bound application (deploy, scripts): the deployer's credentials,
  // falling back to `AUTH0_DOMAIN` / `AUTH0_CLIENT_ID` / `AUTH0_CLIENT_SECRET`.
  const ambient = yield* Effect.serviceOption(Credentials);
  const credentials = Option.isSome(ambient) ? ambient.value : yield* lazyCredentialsFromEnv(http);
  return Context.make(Credentials, credentials).pipe(
    Context.add(HttpClient.HttpClient, http),
    Context.add(Retry, runtimeRetry),
  );
});

/**
 * Resolve a distilled operation once, when the binding's layer is built:
 * with the application {@link Bind} bound into the host, or the deployer's
 * credentials when there is none.
 *
 * @example
 * ```ts
 * const getRole = yield* Auth0Bindings.withCredentials(auth0.getRole);
 * ```
 */
export const withCredentials: <Op>(
  operation: Effect.Effect<Op, never, Auth0OpContext>,
) => Effect.Effect<Op> = Effect.fn(function* <Op>(
  operation: Effect.Effect<Op, never, Auth0OpContext>,
) {
  const context = yield* operationContext;
  return yield* operation.pipe(Effect.provide(context));
});
