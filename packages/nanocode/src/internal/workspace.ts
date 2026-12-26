import { editableText, type Sandbox } from "@alchemy.run/ai/Sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import { failure } from "../Runtime.ts";

const outputLimit = 1_000_000;

export const workspaceHost = Effect.fn(function* (sandbox: Sandbox["Service"], root?: string) {
  const run = Effect.runPromiseWith(yield* Effect.context<RuntimeContext>());
  if (!root) {
    const cwd = yield* sandbox.exec(["pwd"]);
    if (cwd.exitCode !== 0 || cwd.truncated || !cwd.stdout.startsWith("/"))
      return yield* failure(cwd.stderr || "Sandbox has no absolute working directory");
    // Only the newline `pwd` adds: a directory's name can end in a space.
    root = cwd.stdout.replace(/\n$/, "");
  }
  const checked = async (args: string[]) => {
    const result = await run(sandbox.exec(args));
    if (result.exitCode !== 0) throw new Error(result.stderr || args[0] + " failed");
    if (result.truncated) throw new Error(args[0] + "'s output was cut off");
    return result.stdout;
  };
  const withInput = async <A>(data: Uint8Array | string, use: (file: string) => Promise<A>) => {
    const file = (await checked(["mktemp", "/tmp/nanocode.XXXXXXXXXX"])).trimEnd();
    try {
      await run(sandbox.writeFile(file, data));
      return await use(file);
    } finally {
      await checked(["rm", "-f", "--", file]).catch(() => {});
    }
  };
  const host = {
    async read(path) {
      const exists = await run(sandbox.exec(["test", "-e", path]));
      if (exists.exitCode === 1) return null;
      if (exists.exitCode !== 0) throw new Error(exists.stderr);
      // Nanocode's own Edit writes back what it reads here.
      const bytes = await run(sandbox.readFile(path));
      return run(editableText(path, bytes).pipe(Effect.mapError(failure)));
    },
    readBytes: (path) => run(sandbox.readFile(path)),
    write: (path, contents) => run(sandbox.writeFile(path, contents)),
    async writeBytes(path, data, append) {
      if (!append) return run(sandbox.writeFile(path, data));
      await withInput(data, (file) =>
        checked([
          "sh",
          "-c",
          'mkdir -p -- "$(dirname -- "$1")" && cat "$2" >> "$1"',
          "sh",
          path,
          file,
        ]),
      );
    },
    async remove(path) {
      await checked(["rm", "-f", "--", path]);
    },
    async run({ command, cwd, timeout_ms, stdin }, signal) {
      const exec = (args: string[]) =>
        run(sandbox.exec(args, { cwd, timeout: timeout_ms ?? 600_000 }), { signal });
      const {
        stdout,
        stderr,
        exitCode,
        truncated = false,
      } = stdin === undefined
        ? await exec(["bash", "-c", command])
        : await withInput(stdin, (file) =>
            exec(["sh", "-c", 'exec bash -c "$1" < "$2"', "sh", command, file]),
          );
      return {
        stdout: stdout.slice(0, outputLimit),
        stderr: stderr.slice(0, outputLimit),
        exit_code: exitCode,
        truncated: truncated || stdout.length > outputLimit || stderr.length > outputLimit,
      };
    },
  } satisfies Contracts.WorkspaceHost;
  return { root, host };
});
