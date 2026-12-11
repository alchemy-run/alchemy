import { fromApiToken, type Credentials } from "@distilled.cloud/cloudflare/Credentials";
import * as Gateway from "alchemy/Gateway";
import { SandboxGrantTypeId } from "alchemy/Sandbox";
import { Self } from "alchemy/Self";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import {
  CloneRepo,
  DEFAULT_GIT_TOKEN_TTL_SECONDS,
  GitTokens,
  PushRepo,
  type ArtifactsGitOptions,
  type ArtifactsGitRemote,
  type ArtifactsGitRepoClient,
  type ArtifactsGitTokenOptions,
  type ArtifactsGitTokensClient,
  type ArtifactsTokenScope,
} from "./GitRemote.ts";
import {
  artifactsSpellings,
  gitConfig,
  gitReadRequests,
  gitWriteRequests,
  headerEntries,
  makeArtifactsGitClient,
} from "./internal/GitConfig.ts";
import type { Namespace } from "./Namespace.ts";

/** A sandbox binding was asked to expose Artifacts credentials without a `SandboxGateway`. */
export class SandboxNeedsGateway extends Data.TaggedError(
  "Cloudflare.Artifacts.SandboxNeedsGateway",
)<{
  readonly binding: string;
  readonly message: string;
}> {}

const bindArtifactsGitClient = Effect.fn(function* (options: {
  readonly Token: (id: string) => Effect.Effect<AccountApiToken>;
  readonly selfId: string;
  readonly namespace: Namespace;
  readonly scope: ArtifactsTokenScope;
  readonly ttl?: number;
}) {
  const token = yield* options.Token(`${options.selfId}Token`);
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    const { accountId } = yield* CloudflareEnvironment.current;
    // Key policy IDs on namespace + scope so multiple repositories inside the
    // same namespace merge cleanly into one token policy without clobbering
    // read-only vs read-write grants.
    yield* token.bind`Cloudflare.Artifacts.GitRemote(${options.namespace.namespace}, ${options.scope})`(
      {
        policies: [
          {
            effect: "allow",
            permissionGroups: ["Artifacts Write"],
            resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
          },
        ],
      },
    );
  }

  const tokenValue = yield* token.value;
  const accountId = yield* token.accountId;
  const run = <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ): Effect.Effect<A, E> =>
    tokenValue.pipe(
      Effect.flatMap((value) =>
        eff.pipe(
          Effect.provide(
            fromApiToken({ apiToken: value }).pipe(Layer.provideMerge(FetchHttpClient.layer)),
          ),
        ),
      ),
    );

  return makeArtifactsGitClient({
    run,
    accountId,
    namespace: options.namespace.namespace,
    maxScope: options.scope,
    defaultTtlSeconds: options.ttl ?? DEFAULT_GIT_TOKEN_TTL_SECONDS,
  });
});

const makeRepoHandler = (
  Token: (id: string) => Effect.Effect<AccountApiToken>,
  self: Self["Service"],
  config: {
    readonly bindingName: "Cloudflare.Artifacts.CloneRepo" | "Cloudflare.Artifacts.PushRepo";
    readonly scope: ArtifactsTokenScope;
    readonly allow: Gateway.Origin["allow"];
    readonly verb: "clone" | "push";
  },
) =>
  Effect.fn(config.bindingName)(function* (
    namespace: Namespace,
    repo: string,
    options?: ArtifactsGitOptions,
  ) {
    const client = yield* bindArtifactsGitClient({
      Token,
      selfId: self.LogicalId,
      namespace,
      scope: config.scope,
      ttl: options?.ttl,
    });

    const url = client.remoteUrl(repo);
    const mention = Effect.map(
      url,
      (resolved) => `\`git ${config.verb} ${artifactsSpellings(resolved).web}\``,
    );

    // Code only needed inside a sandbox's gateway stays behind this single
    // compile-time flag so other bundles drop it cleanly.
    if (globalThis.__ALCHEMY_GATEWAY__) {
      const upstream = yield* client.makeCachedUpstream(repo, {
        allow: config.allow,
        scope: config.scope,
        ttl: options?.ttl,
      });
      const origin = yield* Gateway.proxy(
        `${config.bindingName}(${namespace.namespace}/${repo})`,
        upstream,
      );
      return {
        url,
        remote: Effect.map(origin, ({ url: proxyUrl, headers }): ArtifactsGitRemote => ({
          url: proxyUrl,
          env: gitConfig(headerEntries(proxyUrl, headers)),
        })),
        mintToken: (override) => client.mintToken(repo, { ...override, scope: config.scope }),
        revokeToken: (tokenId) => client.revokeToken(tokenId),
        [SandboxGrantTypeId]: {
          mention,
          sandbox: (env) =>
            Effect.map(
              Effect.all([Effect.orDie(origin), url]),
              ([{ url: proxyUrl, headers }, realUrl]) => ({
                env: gitConfig(
                  [
                    ...artifactsSpellings(realUrl).all.map(
                      (written) => [`url.${proxyUrl}.insteadOf`, written] as const,
                    ),
                    ...headerEntries(proxyUrl, headers),
                  ],
                  env,
                ),
              }),
            ),
        },
      } satisfies ArtifactsGitRepoClient;
    }

    return {
      url,
      remote: client.remote(repo, { scope: config.scope, ttl: options?.ttl }),
      mintToken: (override) => client.mintToken(repo, { ...override, scope: config.scope }),
      revokeToken: (tokenId) => client.revokeToken(tokenId),
      [SandboxGrantTypeId]: {
        mention,
        sandbox: () =>
          Effect.die(
            new SandboxNeedsGateway({
              binding: config.bindingName,
              message: `${config.bindingName} gives a sandbox its repository only through a gateway: provide a SandboxGateway Layer beneath the binding HTTP layer.`,
            }),
          ),
      },
    } satisfies ArtifactsGitRepoClient;
  });

/**
 * HTTP-backed implementation of {@link CloneRepo}. Works on any host and routes
 * `git clone` / `git fetch` requests through `SandboxGateway` when active so
 * Artifacts credentials never enter the sandbox.
 *
 * ### Cloning through a sandbox gateway
 * **Example:** Provide `CloneRepoHttp` beneath a `SandboxGateway`
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Layer from "effect/Layer";
 *
 * export const AppLayer = Cloudflare.Artifacts.CloneRepoHttp.pipe(
 *   Layer.provide(Cloudflare.Workers.SandboxGateway),
 * );
 * ```
 *
 * @layer
 * @provides Cloudflare.Artifacts.CloneRepo
 * @product Artifacts
 * @category Developer Platform
 */
export const CloneRepoHttp = Layer.effect(
  CloneRepo,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;
    return makeRepoHandler(Token, self, {
      bindingName: "Cloudflare.Artifacts.CloneRepo",
      scope: "read",
      allow: gitReadRequests,
      verb: "clone",
    });
  }),
);

/**
 * HTTP-backed implementation of {@link PushRepo}. Works on any host and routes
 * `git clone`, `git fetch`, and `git push` requests through `SandboxGateway`
 * when active so Artifacts credentials never enter the sandbox.
 *
 * ### Pushing through a sandbox gateway
 * **Example:** Provide `PushRepoHttp` beneath a `SandboxGateway`
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Layer from "effect/Layer";
 *
 * export const AppLayer = Cloudflare.Artifacts.PushRepoHttp.pipe(
 *   Layer.provide(Cloudflare.Workers.SandboxGateway),
 * );
 * ```
 *
 * @layer
 * @provides Cloudflare.Artifacts.PushRepo
 * @product Artifacts
 * @category Developer Platform
 */
export const PushRepoHttp = Layer.effect(
  PushRepo,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;
    return makeRepoHandler(Token, self, {
      bindingName: "Cloudflare.Artifacts.PushRepo",
      scope: "write",
      allow: gitWriteRequests,
      verb: "push",
    });
  }),
);

/**
 * HTTP-backed implementation of {@link GitTokens} for hosts or gateways that
 * mint and revoke repository-scoped Artifacts Git tokens across many dynamic
 * repositories inside a {@link Namespace}.
 *
 * @layer
 * @provides Cloudflare.Artifacts.GitTokens
 * @product Artifacts
 * @category Developer Platform
 */
export const GitTokensHttp = Layer.effect(
  GitTokens,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const self = yield* Self;

    return Effect.fn("Cloudflare.Artifacts.GitTokens")(function* (
      namespace: Namespace,
      options?: ArtifactsGitTokenOptions,
    ) {
      const client = yield* bindArtifactsGitClient({
        Token,
        selfId: self.LogicalId,
        namespace,
        scope: options?.scope ?? "read",
        ttl: options?.ttl,
      });

      return {
        remoteUrl: client.remoteUrl,
        remote: client.remote,
        mintToken: client.mintToken,
        revokeToken: client.revokeToken,
      } satisfies ArtifactsGitTokensClient;
    });
  }),
);
