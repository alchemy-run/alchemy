import { execFileSync } from "node:child_process";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import {
  gitConfig,
  gitHeaderEntries,
  gitInsteadOfEntries,
  isGitRequest,
} from "@/Util/GitRemote.ts";

const git = (env: Record<string, string>, ...args: string[]) =>
  Effect.sync(() =>
    execFileSync("git", args, {
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", HOME: "/nonexistent", ...env },
      encoding: "utf8",
    }).trim(),
  );

describe("GitRemote", { tags: ["unit", "local"] }, () => {
  it.live("git reads the header for the remote's URL and no other", () =>
    Effect.gen(function* () {
      const url = "https://git.example.com/git/ns/repo.git";
      const env = gitConfig(gitHeaderEntries(url, { authorization: "Bearer art_v2_x?expires=1" }));
      expect(yield* git(env, "config", "--get-urlmatch", "http.extraHeader", url)).toBe(
        "authorization: Bearer art_v2_x?expires=1",
      );
      // git exits 1 when no entry applies to the URL.
      const other = yield* git(
        env,
        "config",
        "--get-urlmatch",
        "http.extraHeader",
        "https://other.example.com/",
      ).pipe(Effect.exit);
      expect(Exit.isFailure(other)).toBe(true);
    }),
  );

  it.live("git rewrites every spelling, after entries another binding added", () =>
    Effect.gen(function* () {
      const first = gitConfig([["user.name", "agent"]]);
      const env = gitConfig(
        gitInsteadOfEntries("https://gateway.example.com/~proxy/id", [
          "https://git.example.com/ns/repo",
          "https://git.example.com/ns/repo.git",
        ]),
        first,
      );
      expect(yield* git(env, "config", "user.name")).toBe("agent");
      for (const written of ["repo", "repo.git"]) {
        expect(
          yield* git(env, "ls-remote", "--get-url", `https://git.example.com/ns/${written}`),
        ).toBe("https://gateway.example.com/~proxy/id");
      }
    }),
  );

  it.effect("only git's own requests are allowed", () =>
    Effect.sync(() => {
      const ask = (method: string, path: string, search = "") =>
        isGitRequest({ method, path, search });
      expect(ask("GET", "info/refs", "?service=git-upload-pack")).toBe(true);
      expect(ask("GET", "info/refs", "?service=git-receive-pack")).toBe(true);
      expect(ask("POST", "git-upload-pack")).toBe(true);
      expect(ask("POST", "git-receive-pack")).toBe(true);
      expect(ask("GET", "info/refs")).toBe(false);
      expect(ask("DELETE", "git-receive-pack")).toBe(false);
      expect(ask("GET", "settings")).toBe(false);
    }),
  );
});
