import type * as artifacts from "@distilled.cloud/cloudflare/artifacts";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { SandboxGrantable } from "alchemy/Sandbox";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Namespace } from "./Namespace.ts";

/** Minimum TTL in seconds accepted by Cloudflare Artifacts repository tokens. */
export const MIN_GIT_TOKEN_TTL_SECONDS = 60;

/** Maximum TTL in seconds accepted by Cloudflare Artifacts repository tokens (1 year). */
export const MAX_GIT_TOKEN_TTL_SECONDS = 31_536_000;

/** Default TTL in seconds minted when no explicit `ttl` option is given (1 hour). */
export const DEFAULT_GIT_TOKEN_TTL_SECONDS = 3600;

/** Access scope granted by a Cloudflare Artifacts repository token. */
export type ArtifactsTokenScope = "read" | "write";

/** Options for {@link CloneRepo} and {@link PushRepo}. */
export interface ArtifactsGitOptions {
  /**
   * Lifetime in seconds for minted Smart HTTP Git tokens (`60` to `31536000`).
   * @default 3600
   */
  readonly ttl?: number;
}

/** Options for {@link GitTokens}. */
export interface ArtifactsGitTokenOptions extends ArtifactsGitOptions {
  /**
   * Maximum access scope minted by the client (`"read"` or `"write"`).
   * @default "read"
   */
  readonly scope?: ArtifactsTokenScope;
}

/**
 * Git remote URL and process environment for running `git` CLI commands against
 * a Cloudflare Artifacts repository.
 */
export interface ArtifactsGitRemote {
  /** Remote URL passed to `git clone`, `git fetch`, or `git push`. */
  readonly url: string;
  /**
   * Environment variables carrying `GIT_CONFIG_*` `http.extraHeader` entries
   * and `GIT_TERMINAL_PROMPT=0` so credentials stay in memory rather than
   * `.git/config` or remote URLs.
   */
  readonly env: Readonly<Record<string, string>>;
  /**
   * RFC-3339 expiration timestamp of the backing token when minted directly
   * (omitted behind a `SandboxGateway`, which mints fresh proxy tokens).
   */
  readonly expiresAt?: string;
}

/** Short-lived Smart HTTP Git token returned by {@link ArtifactsGitRepoClient.mintToken}. */
export interface ArtifactsGitToken {
  /** Token identifier returned by Cloudflare (usable with `revokeToken`). */
  readonly id: string | undefined;
  /** Redacted Bearer token secret (`art_v2_...`). */
  readonly plaintext: Redacted.Redacted<string>;
  /** Effective token scope (`"read"` or `"write"`). */
  readonly scope: ArtifactsTokenScope;
  /** RFC-3339 expiration timestamp. */
  readonly expiresAt: string;
  /** Target Smart HTTP remote URL (`https://<accountId>.artifacts.cloudflare.net/git/<ns>/<repo>.git`). */
  readonly remoteUrl: string;
}

/** Caller-side validation failure when minting or revoking an Artifacts Git token. */
export class InvalidArtifactsGitRequest extends Data.TaggedError(
  "Cloudflare.Artifacts.InvalidGitRequest",
)<{
  readonly message: string;
}> {}

/** Requested Artifacts Git token TTL is outside `60..31536000` seconds. */
export class InvalidGitTokenTtl extends Data.TaggedError(
  "Cloudflare.Artifacts.InvalidGitTokenTtl",
)<{
  readonly ttl: number;
  readonly message: string;
}> {}

/** Union of errors returned by {@link ArtifactsGitRepoClient} and {@link ArtifactsGitTokensClient}. */
export type ArtifactsGitError =
  | InvalidArtifactsGitRequest
  | InvalidGitTokenTtl
  | artifacts.CreateTokenError
  | artifacts.RevokeTokenError;

/**
 * Runtime client returned by {@link CloneRepo} and {@link PushRepo}.
 *
 * Implements {@link SandboxGrantable} so agent harnesses using `SandboxGateway`
 * automatically rewrite standard Artifacts HTTPS URLs through the gateway and
 * keep credentials out of the sandbox.
 */
export interface ArtifactsGitRepoClient extends SandboxGrantable {
  /** Canonical Cloudflare Artifacts Smart HTTP URL for the bound repository. */
  readonly url: Effect.Effect<string, never, RuntimeContext>;
  /**
   * Remote URL and `GIT_CONFIG_*` environment for running `git` CLI commands.
   * Re-read this for each command when short TTLs or a `SandboxGateway` are in use.
   */
  readonly remote: Effect.Effect<ArtifactsGitRemote, ArtifactsGitError, RuntimeContext>;
  /** Mint an explicit scoped Smart HTTP token for this repository. */
  mintToken(
    options?: ArtifactsGitOptions,
  ): Effect.Effect<ArtifactsGitToken, ArtifactsGitError, RuntimeContext>;
  /** Revoke a previously minted token by its Cloudflare token ID. */
  revokeToken(tokenId: string): Effect.Effect<void, ArtifactsGitError, RuntimeContext>;
}

/**
 * Namespace-scoped token minting client returned by {@link GitTokens} when a
 * host manages multiple dynamic repositories inside one Artifacts namespace.
 */
export interface ArtifactsGitTokensClient {
  /** Compute the Smart HTTP Git URL for `repo` in the bound namespace. */
  remoteUrl(repo: string): Effect.Effect<string, never, RuntimeContext>;
  /** Mint a scoped token for `repo` and return `{ url, env, expiresAt }` ready for `git`. */
  remote(
    repo: string,
    options?: ArtifactsGitTokenOptions,
  ): Effect.Effect<ArtifactsGitRemote, ArtifactsGitError, RuntimeContext>;
  /** Mint a scoped Smart HTTP token for `repo` inside the bound namespace. */
  mintToken(
    repo: string,
    options?: ArtifactsGitTokenOptions,
  ): Effect.Effect<ArtifactsGitToken, ArtifactsGitError, RuntimeContext>;
  /** Revoke a previously minted token inside the bound namespace. */
  revokeToken(tokenId: string): Effect.Effect<void, ArtifactsGitError, RuntimeContext>;
}

/**
 * Read-only Git remote binding for cloning and fetching a repository inside a
 * {@link Namespace} with the `git` CLI (`scope: "read"`, only `git-upload-pack`
 * allowed through `SandboxGateway`).
 *
 * ### Cloning from a program or sandbox
 * **Example:** Clone a repository with `git`
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { ChildProcess, ChildProcessSpawner } from "effect/process";
 *
 * const Repos = Cloudflare.Artifacts.Namespace("Repos");
 *
 * Effect.gen(function* () {
 *   const repo = yield* Cloudflare.Artifacts.CloneRepo(Repos, "starter-repo");
 *   const { url, env } = yield* repo.remote;
 *   const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
 *   return yield* spawner.spawn(
 *     ChildProcess.make("git", ["clone", url, "work"], { env, extendEnv: true }),
 *   );
 * });
 * ```
 *
 * @binding
 * @product Artifacts
 * @category Developer Platform
 */
export interface CloneRepo extends Binding.Service<
  CloneRepo,
  "Cloudflare.Artifacts.CloneRepo",
  (
    namespace: Namespace,
    repo: string,
    options?: ArtifactsGitOptions,
  ) => Effect.Effect<ArtifactsGitRepoClient>
> {}

export const CloneRepo = Binding.Service<CloneRepo>("Cloudflare.Artifacts.CloneRepo");

/**
 * Read-write Git remote binding for cloning, fetching, branching, committing,
 * and pushing a repository inside a {@link Namespace} with the `git` CLI
 * (`scope: "write"`, allowing `git-upload-pack` and `git-receive-pack`).
 *
 * In a sandbox protected by `SandboxGateway`, `git clone` / `git push` route
 * through the gateway proxy so neither the Cloudflare API token nor the repo's
 * `art_v2_*` bearer secret ever enters the sandbox.
 *
 * ### Cloning and pushing from a sandbox
 * **Example:** Clone and push changes using `git`
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 *
 * const Repos = Cloudflare.Artifacts.Namespace("Repos");
 *
 * Effect.gen(function* () {
 *   const repo = yield* Cloudflare.Artifacts.PushRepo(Repos, "workspace-repo");
 *   return yield* repo.remote;
 * });
 * ```
 *
 * @binding
 * @product Artifacts
 * @category Developer Platform
 */
export interface PushRepo extends Binding.Service<
  PushRepo,
  "Cloudflare.Artifacts.PushRepo",
  (
    namespace: Namespace,
    repo: string,
    options?: ArtifactsGitOptions,
  ) => Effect.Effect<ArtifactsGitRepoClient>
> {}

export const PushRepo = Binding.Service<PushRepo>("Cloudflare.Artifacts.PushRepo");

/**
 * Namespace-level binding for minting and revoking short-lived repository-scoped
 * Smart HTTP Git tokens across dynamic repositories in a {@link Namespace}.
 *
 * ### Minting per-project Git credentials
 * **Example:** Mint a read-write token for a project repository on demand
 * ```typescript
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 *
 * const Repos = Cloudflare.Artifacts.Namespace("Repos");
 *
 * Effect.gen(function* () {
 *   const tokens = yield* Cloudflare.Artifacts.GitTokens(Repos, { scope: "write" });
 *   return yield* tokens.remote("project-42", { ttl: 1800 });
 * });
 * ```
 *
 * @binding
 * @product Artifacts
 * @category Developer Platform
 */
export interface GitTokens extends Binding.Service<
  GitTokens,
  "Cloudflare.Artifacts.GitTokens",
  (
    namespace: Namespace,
    options?: ArtifactsGitTokenOptions,
  ) => Effect.Effect<ArtifactsGitTokensClient>
> {}

export const GitTokens = Binding.Service<GitTokens>("Cloudflare.Artifacts.GitTokens");
