import * as artifacts from "@distilled.cloud/cloudflare/artifacts";
import type { Credentials } from "@distilled.cloud/cloudflare/Credentials";
import type * as Gateway from "alchemy/Gateway";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import {
  DEFAULT_GIT_TOKEN_TTL_SECONDS,
  InvalidArtifactsGitRequest,
  InvalidGitTokenTtl,
  MAX_GIT_TOKEN_TTL_SECONDS,
  MIN_GIT_TOKEN_TTL_SECONDS,
  type ArtifactsGitError,
  type ArtifactsGitRemote,
  type ArtifactsGitToken,
  type ArtifactsGitTokenOptions,
  type ArtifactsTokenScope,
} from "../GitRemote.ts";

/** Refresh gateway-held Artifacts bearer tokens 60 seconds before expiry. */
export const TOKEN_REFRESH_MARGIN_MS = 60_000;

/** Build the canonical Smart HTTP remote URL for a Cloudflare Artifacts repository. */
export const artifactsRemoteUrl = (accountId: string, namespace: string, repo: string): string =>
  `https://${accountId}.artifacts.cloudflare.net/git/${encodeURIComponent(namespace)}/${encodeURIComponent(repo)}.git`;

/** Canonical URL spellings rewritten by `url.<proxy>.insteadOf` inside sandboxes. */
export const artifactsSpellings = (remoteUrl: string) => {
  const withoutDotGit = remoteUrl.replace(/\/+$/, "").replace(/\.git$/, "");
  return {
    web: withoutDotGit,
    all: [withoutDotGit, `${withoutDotGit}.git`] as const,
  };
};

/**
 * Append Git configuration entries onto `env` via `GIT_CONFIG_COUNT` /
 * `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n` without clobbering prior bindings,
 * and disable interactive prompts (`GIT_TERMINAL_PROMPT=0`).
 */
export const gitConfig = (
  entries: ReadonlyArray<readonly [key: string, value: string]>,
  env: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> => {
  const parsed = Number(env.GIT_CONFIG_COUNT ?? 0);
  const count = Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(count + entries.length),
    ...Object.fromEntries(
      entries.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${count + index}`, key],
        [`GIT_CONFIG_VALUE_${count + index}`, value],
      ]),
    ),
    GIT_TERMINAL_PROMPT: "0",
  };
};

/** Config entries that send `headers` only when talking to `url`. */
export const headerEntries = (url: string, headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).map(
    ([name, value]) => [`http.${url}.extraHeader`, `${name}: ${value}`] as const,
  );

/** Smart HTTP filter allowing read-only Git operations (`clone`, `fetch`, `ls-remote`). */
export const gitReadRequests = (request: {
  readonly method: string;
  readonly path: string;
  readonly search: string;
}): boolean => {
  const service = new URLSearchParams(request.search).get("service");
  return request.method === "GET"
    ? request.path === "info/refs" && service === "git-upload-pack"
    : request.method === "POST" && request.path === "git-upload-pack";
};

/** Smart HTTP filter allowing read and write Git operations (`clone`, `fetch`, `push`). */
export const gitWriteRequests = (request: {
  readonly method: string;
  readonly path: string;
  readonly search: string;
}): boolean => {
  const service = new URLSearchParams(request.search).get("service");
  return request.method === "GET"
    ? request.path === "info/refs" &&
        (service === "git-upload-pack" || service === "git-receive-pack")
    : request.method === "POST" &&
        (request.path === "git-upload-pack" || request.path === "git-receive-pack");
};

/** Validate that a token lifetime is an integer within Cloudflare's `60..31536000` range. */
export const validateGitTokenTtl = (
  ttl: number | undefined,
  fallback = DEFAULT_GIT_TOKEN_TTL_SECONDS,
): Effect.Effect<number, InvalidGitTokenTtl> => {
  const resolved = ttl ?? fallback;
  if (
    !Number.isInteger(resolved) ||
    resolved < MIN_GIT_TOKEN_TTL_SECONDS ||
    resolved > MAX_GIT_TOKEN_TTL_SECONDS
  ) {
    return Effect.fail(
      new InvalidGitTokenTtl({
        ttl: resolved,
        message: `Artifacts token ttl must be an integer between ${MIN_GIT_TOKEN_TTL_SECONDS} and ${MAX_GIT_TOKEN_TTL_SECONDS} seconds, got ${resolved}.`,
      }),
    );
  }
  return Effect.succeed(resolved);
};

/** Validate a repository name before issuing API calls or building remote URLs. */
export const validateRepoName = (
  repo: string,
): Effect.Effect<string, InvalidArtifactsGitRequest> => {
  if (
    repo.length === 0 ||
    repo.length > 128 ||
    repo.trim() !== repo ||
    repo === "." ||
    repo === ".." ||
    repo.includes("..") ||
    repo.includes("/") ||
    repo.includes("\\") ||
    repo.includes("?") ||
    repo.includes("#") ||
    /\s/.test(repo)
  ) {
    return Effect.fail(
      new InvalidArtifactsGitRequest({
        message: `Invalid Cloudflare Artifacts repository name ${JSON.stringify(repo)}. Expected a non-empty name without path separators or whitespace.`,
      }),
    );
  }
  return Effect.succeed(repo);
};

/**
 * Auth and configuration context required by {@link makeArtifactsGitClient}.
 *
 * NOT exported from `index.ts`.
 */
export interface ArtifactsGitAuth {
  readonly run: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E>;
  readonly accountId: Effect.Effect<string>;
  readonly namespace: string;
  readonly maxScope: ArtifactsTokenScope;
  readonly defaultTtlSeconds: number;
}

interface CachedOrigin {
  readonly origin: Gateway.Origin;
  readonly refreshAfterMs: number;
}

/**
 * Build the pure client helpers shared across `CloneRepo`, `PushRepo`, and
 * `GitTokens`, including gateway origin token caching.
 *
 * NOT exported from `index.ts`.
 */
export const makeArtifactsGitClient = (auth: ArtifactsGitAuth) => {
  const remoteUrl = (repo: string): Effect.Effect<string> =>
    Effect.map(auth.accountId, (accountId) => artifactsRemoteUrl(accountId, auth.namespace, repo));

  const mintToken = (
    repo: string,
    options?: ArtifactsGitTokenOptions,
  ): Effect.Effect<ArtifactsGitToken, ArtifactsGitError> =>
    Effect.gen(function* () {
      const validRepo = yield* validateRepoName(repo);
      const requestedScope = options?.scope ?? auth.maxScope;
      if (auth.maxScope === "read" && requestedScope === "write") {
        return yield* new InvalidArtifactsGitRequest({
          message:
            'Cannot mint a "write" token from a read-only Artifacts Git binding (use PushRepo or GitTokens({ scope: "write" })).',
        });
      }
      const ttl = yield* validateGitTokenTtl(options?.ttl, auth.defaultTtlSeconds);
      const accountId = yield* auth.accountId;

      const created = yield* auth.run(
        artifacts.createToken({
          accountId,
          namespace: auth.namespace,
          repo: validRepo,
          scope: requestedScope,
          ttl,
        }),
      );

      const plaintext = Redacted.isRedacted(created.plaintext)
        ? created.plaintext
        : Redacted.make(created.plaintext);
      const now = yield* DateTime.now;
      const fallbackExpiresAt = DateTime.formatIso(
        DateTime.addDuration(now, Duration.seconds(ttl)),
      );
      const expiresAt = created.expiresAt ?? fallbackExpiresAt;
      const effectiveScope: ArtifactsTokenScope =
        created.scope === "read" || created.scope === "write" ? created.scope : requestedScope;

      return {
        id: created.id ?? undefined,
        plaintext,
        scope: effectiveScope,
        expiresAt,
        remoteUrl: artifactsRemoteUrl(accountId, auth.namespace, validRepo),
      };
    });

  const revokeToken = (tokenId: string): Effect.Effect<void, ArtifactsGitError> =>
    Effect.gen(function* () {
      if (tokenId.length === 0 || tokenId.trim() !== tokenId || tokenId.includes("/")) {
        return yield* new InvalidArtifactsGitRequest({
          message: `Invalid Artifacts token id ${JSON.stringify(tokenId)}.`,
        });
      }
      const accountId = yield* auth.accountId;
      yield* auth.run(
        artifacts.revokeToken({
          accountId,
          namespace: auth.namespace,
          tokenId,
        }),
      );
    });

  const remote = (
    repo: string,
    options?: ArtifactsGitTokenOptions,
  ): Effect.Effect<ArtifactsGitRemote, ArtifactsGitError> =>
    Effect.map(mintToken(repo, options), (minted): ArtifactsGitRemote => {
      const headers = {
        Authorization: `Bearer ${Redacted.value(minted.plaintext)}`,
      };
      return {
        url: minted.remoteUrl,
        env: gitConfig(headerEntries(minted.remoteUrl, headers)),
        expiresAt: minted.expiresAt,
      };
    });

  const makeCachedUpstream = (
    repo: string,
    options: {
      readonly allow: Gateway.Origin["allow"];
      readonly refreshMarginMs?: number;
      readonly scope?: ArtifactsTokenScope;
      readonly ttl?: number;
    },
  ): Effect.Effect<Effect.Effect<Gateway.Origin, ArtifactsGitError>> =>
    Effect.gen(function* () {
      const refreshMarginMs = options.refreshMarginMs ?? TOKEN_REFRESH_MARGIN_MS;
      const lock = yield* Semaphore.make(1);
      const cached = yield* Ref.make<CachedOrigin | undefined>(undefined);

      return lock.withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const current = yield* Ref.get(cached);
          if (current !== undefined && now < current.refreshAfterMs) {
            return current.origin;
          }

          const minted = yield* mintToken(repo, {
            scope: options.scope,
            ttl: options.ttl,
          });
          const parsedExpiry = DateTime.make(minted.expiresAt);
          const expiresAtMs = Option.isSome(parsedExpiry)
            ? parsedExpiry.value.epochMilliseconds
            : now;
          const remainingMs = Math.max(0, expiresAtMs - now);
          const marginMs =
            remainingMs === 0
              ? 0
              : Math.min(refreshMarginMs, Math.max(1_000, Math.floor(remainingMs / 2)));
          const origin: Gateway.Origin = {
            url: minted.remoteUrl,
            headers: {
              Authorization: `Bearer ${Redacted.value(minted.plaintext)}`,
            },
            allow: options.allow,
          };
          yield* Ref.set(cached, {
            origin,
            refreshAfterMs: expiresAtMs - marginMs,
          });
          return origin;
        }),
      );
    });

  return {
    remoteUrl,
    mintToken,
    revokeToken,
    remote,
    makeCachedUpstream,
  };
};
