import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { SandboxGrantable } from "alchemy/Sandbox";
import type { GitRemote } from "alchemy/Util/GitRemote";
import type * as Effect from "effect/Effect";
import type { Repository } from "./Repository.ts";

export type { GitRemote };

export interface PushRepositoryClient extends SandboxGrantable {
  /**
   * The repository as a git remote this host may clone, fetch and push.
   * Read it for each command: behind a gateway its credential stops working
   * after 15 minutes.
   */
  readonly remote: Effect.Effect<GitRemote, never, RuntimeContext>;
}

/**
 * Clone, fetch and push a repository with the `git` CLI.
 *
 * In a sandbox with a gateway, the remote is the gateway: it forwards git's
 * requests to GitHub with the token, which never enters the sandbox. The
 * gateway forwards git's fetch and push requests for this repository and
 * nothing else.
 *
 * ### Pushing from a program
 * **Example:** Clone, commit and push
 * ```typescript
 * const repo = yield* GitHub.PushRepository(MyRepo);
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
 * so the agent runs `git clone` and `git push` with the repository's own
 * GitHub URL. The model reads the mention as
 * `git push https://github.com/<owner>/<repo>`.
 *
 * **Example:** A process that pushes with git
 * ```typescript
 * export class Engineer extends AI.Process<Engineer>()("Engineer", {
 *   description: "Fix an issue and push a branch.",
 * })`
 *   Fix the issue with ${AI.CodingTools}, then push your branch with
 *   ${GitHub.PushRepository(MyRepo)}.
 * ` {}
 * ```
 *
 * @binding
 * @product Repository
 */
export interface PushRepository extends Binding.Service<
  PushRepository,
  "GitHub.PushRepository",
  (repo: Repository) => Effect.Effect<PushRepositoryClient>
> {}

export const PushRepository = Binding.Service<PushRepository>("GitHub.PushRepository");
