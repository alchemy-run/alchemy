import * as GitHub from "@alchemy.run/github";

export const owner = "alchemy-run-test";
export const repository = "alchemy-example-nanocode-issue-bot";

/** The repository the bot answers issues on. */
export const Repo = GitHub.Repository("Repo", {
  owner,
  name: repository,
  visibility: "public",
  description:
    "Issues here are answered by a Nanocode agent (alchemy example cloudflare-nanocode-github)",
  autoInit: true,
});

/** Hidden in every comment the bot posts, so it never answers itself. */
export const MARKER = "<!-- issue-bot -->";
