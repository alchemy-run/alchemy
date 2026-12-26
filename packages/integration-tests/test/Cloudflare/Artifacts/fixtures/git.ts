import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

class GitFailed extends Data.TaggedError("GitFailed")<{
  command: string;
  stderr: string;
}> {
  override get message() {
    return `git ${this.command} failed: ${this.stderr}`;
  }
}

/**
 * Run `git` in `cwd`. The auth header travels through `GIT_CONFIG_*` env vars
 * rather than argv, so a failure message never carries the token.
 */
export const git = (cwd: string, args: string[], token?: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const proc = yield* ChildProcess.make("git", args, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      extendEnv: true,
      env: {
        GIT_TERMINAL_PROMPT: "0",
        // A rejected test token must never fall back to a host credential helper.
        GIT_CONFIG_COUNT: token ? "2" : "1",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_AUTHOR_NAME: "Alchemy Test",
        GIT_AUTHOR_EMAIL: "test@alchemy.run",
        GIT_COMMITTER_NAME: "Alchemy Test",
        GIT_COMMITTER_EMAIL: "test@alchemy.run",
        ...(token
          ? {
              GIT_CONFIG_KEY_1: "http.extraHeader",
              GIT_CONFIG_VALUE_1: Redacted.make(`Authorization: Bearer ${Redacted.value(token)}`),
            }
          : {}),
      },
    });
    const [stderr, code] = yield* Effect.all(
      [proc.stderr.pipe(Stream.decodeText(), Stream.mkString), proc.exitCode],
      { concurrency: "unbounded" },
    );
    if (code !== 0) {
      return yield* new GitFailed({ command: args[0]!, stderr });
    }
  }).pipe(Effect.scoped);

/** Push the same two commits through the live and local Artifacts bindings. */
export const pushHistory = (remote: string, token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-artifacts-" });
    const dataPath = path.join(dir, "data.json");
    yield* git(dir, ["init", "-b", "main"]);
    yield* fs.writeFileString(path.join(dir, "README.md"), "# pushed\n");
    yield* fs.writeFileString(dataPath, `{"v":1}`);
    yield* git(dir, ["add", "-A"]);
    yield* git(dir, ["commit", "-m", "first"]);
    yield* fs.writeFileString(dataPath, `{"v":2}`);
    yield* git(dir, ["commit", "-am", "second"]);
    yield* git(dir, ["push", remote, "HEAD:main"], token);
  }).pipe(Effect.scoped);
