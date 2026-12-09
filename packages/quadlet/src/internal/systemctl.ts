import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { ExecResult, QuadletHostError, Transport } from "./host.ts";

/** Which systemd manager a unit belongs to. */
export type UnitScope = "system" | "user";

/** A command (`systemctl`, `podman`, `loginctl`, `sh`, ...) exited non-zero. */
export class QuadletCommandError extends Data.TaggedError("QuadletCommandError")<{
  readonly args: ReadonlyArray<string>;
  readonly exitCode: number;
  readonly message: string;
}> {}

/** A command succeeded but printed something Alchemy cannot use, or an object it just wrote is missing. */
export class QuadletOutputError extends Data.TaggedError("QuadletOutputError")<{
  readonly args: ReadonlyArray<string>;
  readonly message: string;
  /** The error that caused this one, when there is one. */
  readonly cause?: unknown;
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

export interface CommandOptions {
  /** Standard input. Kept off the command line, so a secret can travel here. */
  readonly stdin?: string | Uint8Array;
  /** A non-zero exit that still counts as success: the idempotent "no such object" of a delete. */
  readonly accept?: (result: ExecResult) => boolean;
  /** What the error and the span show instead of `argv`, when `argv` should not be echoed. */
  readonly display?: ReadonlyArray<string>;
}

/**
 * Run a command that must succeed: a non-zero exit is a {@link QuadletCommandError}
 * unless `accept` says the result is fine. The one place an exit code becomes a
 * typed failure.
 */
export const command = (
  transport: Transport,
  argv: ReadonlyArray<string>,
  options: CommandOptions = {},
): Effect.Effect<ExecResult, QuadletHostError | QuadletCommandError> => {
  const shown = options.display ?? argv;
  return transport
    .exec(argv, options.stdin === undefined ? undefined : { stdin: options.stdin })
    .pipe(
      Effect.flatMap((result) =>
        result.exitCode === 0 || options.accept?.(result) === true
          ? Effect.succeed(result)
          : Effect.fail(
              new QuadletCommandError({
                args: shown,
                exitCode: result.exitCode,
                message: `${shown.join(" ")} exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim() || "no output"}`,
              }),
            ),
      ),
      Effect.withSpan("quadlet.command", {
        attributes: {
          command: shown.slice(0, 3).join(" "),
          host: transport.host?.address ?? "local",
        },
      }),
    );
};

/** Run a command that must succeed and return its trimmed standard output. */
export const succeeds = (
  transport: Transport,
  argv: ReadonlyArray<string>,
): Effect.Effect<string, QuadletHostError | QuadletCommandError> =>
  command(transport, argv).pipe(Effect.map((result) => result.stdout.trim()));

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

/**
 * Whether a failed `podman <kind> exists` (or `artifact inspect`) means "missing".
 * `exists` exits 1 for a missing object; an artifact has no `exists`, so `inspect`
 * exits 125 and says it does not exist. Any other failure is a real error.
 */
const isMissing = (kind: PodmanKind, result: ExecResult) =>
  kind === "artifact"
    ? result.exitCode === 125 && /does not exist|no such/i.test(result.stderr)
    : result.exitCode === 1;

/** `podman <kind> exists`, for the object a Quadlet unit created. An artifact has no `exists`: `inspect` fails when it is missing. */
export const makePodman = (transport: Transport) => {
  const argv = (...args: ReadonlyArray<string>) => ["podman", ...args];
  return {
    /** `false` only when Podman says the object is missing: a storage or permission failure is a {@link QuadletCommandError}. */
    exists: (kind: PodmanKind, name: string) =>
      command(transport, argv(kind, kind === "artifact" ? "inspect" : "exists", name), {
        accept: (result) => isMissing(kind, result),
      }).pipe(Effect.map((result) => result.exitCode === 0)),
    /** Remove an object. Never forced: that would remove the containers using it. A missing object is not an error. */
    remove: (kind: PodmanKind, name: string) =>
      command(transport, argv(kind, "rm", name), {
        accept: (result) => /no such|not found|does not exist/i.test(result.stderr),
      }).pipe(Effect.asVoid),
  };
};
