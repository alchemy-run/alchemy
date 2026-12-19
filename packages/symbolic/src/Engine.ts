import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

/** The native engine could not be started, or gave no report. */
export class EngineError extends Data.TaggedError("EngineError")<{ readonly reason: string }> {}

/** Where `@alchemy.run/symbolic` is installed: this file is in its `src` or its `lib`. */
export const home = (): string => fileURLToPath(new URL("..", import.meta.url));

/**
 * Where the package of this platform's engine is installed, with the solver
 * built into it: `@alchemy.run/symbolic` lists one for each platform, and a
 * package manager installs the one that fits. `undefined` where none is:
 * optional dependencies were left out, or `node_modules` was copied from
 * another machine.
 */
const platformed = (): string | undefined => {
  try {
    return dirname(
      createRequire(join(home(), "package.json")).resolve(
        `@alchemy.run/symbolic-${process.platform}-${process.arch}/package.json`,
      ),
    );
  } catch {
    return undefined;
  }
};

/**
 * The engine's program: the one named, then the one built in this repository,
 * then the one this platform's package holds, with the solver in it, then the
 * one `@alchemy.run/symbolic` carries for this platform. `undefined` where
 * there is none.
 */
export const binary = (named?: string): string | undefined => {
  if (named !== undefined && named !== "") return named;
  const program = process.platform === "win32" ? "symbolic.exe" : "symbolic";
  const local = fileURLToPath(
    new URL(`../../../crates/target/release/${program}`, import.meta.url),
  );
  if (existsSync(local)) return local;
  const whole = platformed();
  const fitted = whole === undefined ? undefined : join(whole, "bin", program);
  if (fitted !== undefined && existsSync(fitted)) return fitted;
  const shipped = join(home(), "bin", `${process.platform}-${process.arch}`, program);
  return existsSync(shipped) ? shipped : undefined;
};

/**
 * Give the engine one request and read its one report: the last line it
 * prints, which is JSON. `program` is {@link binary}'s where left out.
 */
export const ask = (request: string, program = binary()): Effect.Effect<unknown, EngineError> =>
  Effect.callback<unknown, EngineError>((resume) => {
    if (program === undefined || !existsSync(program)) {
      return resume(
        Effect.fail(
          new EngineError({
            reason:
              program === undefined
                ? `@alchemy.run/symbolic has no engine for ${process.platform}-${process.arch}`
                : `${program} is not there: the engine's program`,
          }),
        ),
      );
    }
    const child = spawn(program, [], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => resume(Effect.fail(new EngineError({ reason: String(error) }))));
    // The engine may be gone before it has read everything: that is said when it closes.
    child.stdin.on("error", () => {});
    child.on("close", () => {
      const line = out.trim().split("\n").at(-1) ?? "";
      resume(
        line.startsWith("{")
          ? Effect.try({
              try: () => JSON.parse(line) as unknown,
              catch: () => new EngineError({ reason: "its report is not JSON" }),
            })
          : Effect.fail(new EngineError({ reason: err.trim() || "it gave no report" })),
      );
    });
    child.stdin.end(request);
    return Effect.sync(() => void child.kill());
  });
