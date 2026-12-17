import type { Sandbox } from "@alchemy.run/ai/Sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

export const workspaceHost = Effect.fn(function* (sandbox: Sandbox["Service"], root?: string) {
  const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
  if (!root) {
    const cwd = yield* sandbox.exec(["pwd"]);
    if (cwd.exitCode !== 0 || !cwd.stdout.startsWith("/"))
      return yield* failure(cwd.stderr || "Sandbox has no absolute working directory");
    root = cwd.stdout.trimEnd();
  }
  const host: Contracts.WorkspaceHost = {
    async read(path) {
      const exists = await run(sandbox.exec(["test", "-e", path]));
      if (exists.exitCode === 1) return null;
      if (exists.exitCode !== 0) throw new Error(exists.stderr);
      return run(sandbox.readTextFile(path));
    },
    readBytes: (path) => run(sandbox.readFile(path)),
    write: (path, contents) => run(sandbox.writeFile(path, contents)),
    async remove(path) {
      const result = await run(sandbox.exec(["rm", "-f", "--", path]));
      if (result.exitCode !== 0) throw new Error(result.stderr);
    },
    async run({ command, cwd, timeout_ms, stdin }, signal) {
      const args =
        stdin === undefined
          ? ["sh", "-c", command]
          : ["sh", "-c", 'printf %s "$1" | sh -c "$2"', "sh", stdin, command];
      const { stdout, stderr, exitCode } = await run(
        sandbox.exec(args, { cwd, timeout: timeout_ms ?? undefined }),
        { signal },
      );
      return { stdout, stderr, exit_code: exitCode, truncated: false };
    },
  };
  return { root, host };
});
