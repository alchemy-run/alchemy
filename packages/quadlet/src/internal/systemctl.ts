import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

/** Which systemd manager a unit belongs to. */
export type UnitScope = "system" | "user";

/** `systemctl` could not be run, or exited non-zero. */
export class SystemctlError extends Data.TaggedError("QuadletSystemctlError")<{
  readonly args: ReadonlyArray<string>;
  readonly exitCode: number | undefined;
  readonly message: string;
}> {}

/** What systemd reports about a unit. */
export interface UnitState {
  /** `loaded` once the generator has produced the unit. */
  loadState: string;
  /** `active`, `inactive`, `activating`, `failed`, ... */
  activeState: string;
  /** `generated` for a Quadlet unit; `enabled` never applies to transient units. */
  unitFileState: string;
}

interface SystemctlResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * A thin `systemctl` runner. Every call goes through the platform's
 * `ChildProcessSpawner`, so it is traced, interruptible and testable.
 */
export const makeSystemctl = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = (scope: UnitScope, args: ReadonlyArray<string>) => {
    const full = scope === "user" ? ["--user", ...args] : [...args];
    return spawner
      .spawn(
        ChildProcess.make("systemctl", full, {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          detached: false,
          extendEnv: true,
        }),
      )
      .pipe(
        Effect.flatMap((child) =>
          Effect.all(
            {
              exitCode: child.exitCode,
              stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString),
              stderr: child.stderr.pipe(Stream.decodeText, Stream.mkString),
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.mapError(
          (error) =>
            new SystemctlError({
              args: full,
              exitCode: undefined,
              message: `Failed to run \`systemctl\`; is systemd available on this host? ${String(error)}`,
            }),
        ),
        Effect.scoped,
        Effect.map(
          (result): SystemctlResult => ({
            exitCode: Number(result.exitCode),
            stdout: result.stdout.trim(),
            stderr: result.stderr.trim(),
          }),
        ),
      );
  };

  /** Run a command that must succeed. */
  const ok = (scope: UnitScope, args: ReadonlyArray<string>) =>
    run(scope, args).pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0
          ? Effect.succeed(result)
          : Effect.fail(
              new SystemctlError({
                args,
                exitCode: result.exitCode,
                message: `systemctl ${args.join(" ")} exited ${result.exitCode}: ${result.stderr || result.stdout}`,
              }),
            ),
      ),
    );

  /**
   * Observe a unit. `undefined` when systemd does not know it (the generator
   * has not produced it, or it was removed): `show` still exits 0 for an
   * unknown unit and reports `LoadState=not-found`.
   */
  const show = (scope: UnitScope, unit: string) =>
    ok(scope, ["show", unit, "--property=LoadState,ActiveState,UnitFileState"]).pipe(
      Effect.map((result): UnitState | undefined => {
        const values = Object.fromEntries(
          result.stdout.split("\n").flatMap((line) => {
            const at = line.indexOf("=");
            return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 1)] as const];
          }),
        );
        const loadState = values.LoadState;
        if (loadState === undefined || loadState === "not-found") return undefined;
        return {
          loadState,
          activeState: values.ActiveState ?? "unknown",
          unitFileState: values.UnitFileState ?? "unknown",
        };
      }),
    );

  return {
    daemonReload: (scope: UnitScope) => ok(scope, ["daemon-reload"]),
    start: (scope: UnitScope, unit: string) => ok(scope, ["start", unit]),
    restart: (scope: UnitScope, unit: string) => ok(scope, ["restart", unit]),
    stop: (scope: UnitScope, unit: string) => ok(scope, ["stop", unit]),
    show,
  };
});
