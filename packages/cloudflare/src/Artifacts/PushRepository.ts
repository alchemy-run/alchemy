import type { CreateNamespaceTokenError } from "@distilled.cloud/cloudflare/unstable/artifacts";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { SandboxGrantable } from "alchemy/Sandbox";
import type { GitRemote } from "alchemy/Util/GitRemote";
import type * as Effect from "effect/Effect";
import type { Repository } from "./Repository.ts";

export interface PushRepositoryClient extends SandboxGrantable {
  /**
   * The repository as a git remote this host may clone, fetch and push.
   * Read it for each command: its credential works for at least 15 minutes,
   * or for 15 minutes behind a gateway.
   */
  readonly remote: Effect.Effect<GitRemote, CreateNamespaceTokenError, RuntimeContext>;
}

/**
 * Clone, fetch and push a Cloudflare Artifacts repository with the `git` CLI.
 *
 * Git authenticates with a token that opens this one repository and expires
 * within the hour. In a sandbox with a gateway, the remote is the gateway:
 * it adds the token to git's requests for this repository and forwards
 * nothing else, so no credential enters the sandbox.
 *
 * ### Pushing from a program
 * **Example:** Clone, commit and push
 * ```typescript
 * const repo = yield* Cloudflare.Artifacts.PushRepository(MyRepo);
 * // in fetch:
 * const { url, env } = yield* repo.remote;
 * yield* ChildProcess.make("git", ["clone", url, "work"], { env, extendEnv: true }).pipe(
 *   ChildProcess.exitCode,
 * );
 * ```
 *
 * ### Pushing from an agent's sandbox
 * Mention the binding in an `AI.Process`: every command the process's
 * sessions run in their sandbox reaches the repository through the gateway,
 * so the agent runs `git clone` and `git push` with the repository's own URL.
 *
 * **Example:** A process that pushes with git
 * ```typescript
 * export class Engineer extends AI.Process<Engineer>()("Engineer", {
 *   description: "Fix an issue and push a branch.",
 * })`
 *   Fix the issue with ${AI.CodingTools}, then push your branch with
 *   ${Cloudflare.Artifacts.PushRepository(MyRepo)}.
 * ` {}
 * ```
 *
 * @binding
 * @product Artifacts
 * @category Developer Platform
 */
export interface PushRepository extends Binding.Service<
  PushRepository,
  "Cloudflare.Artifacts.PushRepository",
  (repo: Repository) => Effect.Effect<PushRepositoryClient>
> {}

export const PushRepository = Binding.Service<PushRepository>(
  "Cloudflare.Artifacts.PushRepository",
);
