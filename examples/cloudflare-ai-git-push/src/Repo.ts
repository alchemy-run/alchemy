import * as GitHub from "@alchemy.run/github";

/** The repository the agent pushes branches to. */
export const Repo = GitHub.Repository("Repo", {
  owner: "alchemy-run-test",
  name: "alchemy-example-ai-git-push",
  visibility: "public",
  description: "An agent pushes branches here with git (alchemy example cloudflare-ai-git-push)",
  autoInit: true,
});
