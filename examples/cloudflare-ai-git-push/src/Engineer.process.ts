import * as AI from "@alchemy.run/ai";
import * as GitHub from "@alchemy.run/github";
import { Repo } from "./Repo.ts";

/** Makes a change and pushes it as a branch. One session per task. */
export class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}

/**
 * The prose mentions the binding, so the session's sandbox may clone and
 * push the repository with git. The GitHub token stays in the gateway:
 * git's requests go through it.
 */
export const EngineerLive = Engineer.toLayer({
  description: "Make the change you are asked for and push it as a branch.",
})`
  You work in a sandbox with ${AI.Bash}, ${AI.Read}, ${AI.Edit} and ${AI.Write}.
  It may run ${GitHub.PushRepository(Repo)}, with no credentials of your own.

  Clone that repository, make the change you are asked for, commit it, and
  push it to a new branch. Reply with the branch's name and the commit you pushed.
`;
