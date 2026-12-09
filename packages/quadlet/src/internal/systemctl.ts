import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { HostError, Transport } from "./host.ts";

/** Which systemd manager a unit belongs to. */
export type UnitScope = "system" | "user";

/** `systemctl` or `podman` exited non-zero. */
export class SystemctlError extends Data.TaggedError("QuadletSystemctlError")<{
  readonly args: ReadonlyArray<string>;
  readonly exitCode: number;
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

/** Run a command that must succeed. */
export const succeeds = (
  transport: Transport,
  argv: ReadonlyArray<string>,
): Effect.Effect<string, HostError | SystemctlError> =>
  transport.exec(argv).pipe(
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.succeed(result.stdout.trim())
        : Effect.fail(
            new SystemctlError({
              args: argv,
              exitCode: result.exitCode,
              message: `${argv.join(" ")} exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim() || "no output"}`,
            }),
          ),
    ),
  );

const systemctlArgs = (scope: UnitScope, args: ReadonlyArray<string>) => [
  "systemctl",
  ...(scope === "user" ? ["--user"] : []),
  ...args,
];

/** A thin `systemctl` runner over a {@link Transport}, so it works on any host. */
export const makeSystemctl = (transport: Transport) => {
  const ok = (scope: UnitScope, args: ReadonlyArray<string>) =>
    succeeds(transport, systemctlArgs(scope, args));

  /**
   * Observe a unit. `undefined` when systemd does not know it (the generator
   * has not produced it, or it was removed): `show` still exits 0 for an
   * unknown unit and reports `LoadState=not-found`.
   */
  const show = (scope: UnitScope, unit: string) =>
    ok(scope, ["show", unit, "--property=LoadState,ActiveState,UnitFileState"]).pipe(
      Effect.map((stdout): UnitState | undefined => {
        const values = Object.fromEntries(
          stdout.split("\n").flatMap((line) => {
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
    /** Clear a unit's failed state and its start-rate counters, so an explicit start is not refused as "too often". */
    resetFailed: (scope: UnitScope, unit: string) => ok(scope, ["reset-failed", unit]),
    stop: (scope: UnitScope, unit: string) => ok(scope, ["stop", unit]),
    show,
    /** Whether `loginctl` reports the user as lingering: a user manager that outlives their sessions. */
    lingers: (user: string) =>
      succeeds(transport, ["loginctl", "show-user", user, "--property=Linger", "--value"]).pipe(
        Effect.map((stdout) => stdout === "yes"),
      ),
  };
};

export type Systemctl = ReturnType<typeof makeSystemctl>;

/** The `podman` object kinds a Quadlet file creates. */
export type PodmanKind = "volume" | "network" | "pod" | "image" | "artifact";

/** `podman <kind> exists`, for the object a Quadlet unit created. An artifact has no `exists`: `inspect` fails when it is missing. */
export const makePodman = (transport: Transport) => {
  const argv = (...args: ReadonlyArray<string>) => ["podman", ...args];
  return {
    exists: (kind: PodmanKind, name: string) =>
      transport
        .exec(argv(kind, kind === "artifact" ? "inspect" : "exists", name))
        .pipe(Effect.map((result) => result.exitCode === 0)),
    /** Remove an object. Never forced: that would remove the containers using it. A missing object is not an error. */
    remove: (kind: PodmanKind, name: string) =>
      transport.exec(argv(kind, "rm", name)).pipe(
        Effect.flatMap((result) =>
          result.exitCode === 0 || /no such|not found|does not exist/i.test(result.stderr)
            ? Effect.void
            : Effect.fail(
                new SystemctlError({
                  args: argv(kind, "rm", name),
                  exitCode: result.exitCode,
                  message: `podman ${kind} rm ${name} exited ${result.exitCode}: ${result.stderr.trim()}`,
                }),
              ),
        ),
      ),
  };
};
