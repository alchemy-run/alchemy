import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

/** Run a command on this machine and return its exit code and output, read out of band of the provider. */
export const run = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const result = yield* spawner
      .spawn(
        ChildProcess.make(argv[0]!, argv.slice(1), {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      )
      .pipe(
        Effect.flatMap((child) =>
          Effect.all(
            {
              exitCode: child.exitCode,
              stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString),
            },
            { concurrency: "unbounded" },
          ),
        ),
        Effect.scoped,
      );
    return { exitCode: Number(result.exitCode), stdout: result.stdout.trim() };
  });

/**
 * A command that runs for a while and stops cleanly on SIGTERM. A bare `sleep`
 * is PID 1 in its container and ignores SIGTERM, so Podman would wait 10s,
 * kill it, and systemd would report the unit as `failed`.
 */
export const LONG_RUNNING = `sh -c "trap 'exit 0' TERM; sleep 300 & wait"`;

/** The login user's Quadlet directory: these tests drive `systemctl --user`, never the machine's units. */
export const userDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME");
  return path.join(home, ".config", "containers", "systemd");
});

const property = (unit: string, name: string) =>
  run(["systemctl", "--user", "show", unit, `--property=${name}`, "--value"]).pipe(
    Effect.map((result) => result.stdout),
  );

/** What systemd itself reports for a user unit: `loaded`, or `not-found` once it is gone. */
export const loadState = (unit: string) => property(unit, "LoadState");

/** `active`, `inactive`, `failed`, ... */
export const activeState = (unit: string) => property(unit, "ActiveState");

/** Whether `podman <kind> exists <name>` finds the object. */
export const podmanExists = (
  kind: "container" | "volume" | "network" | "pod" | "image",
  name: string,
) => run(["podman", kind, "exists", name]).pipe(Effect.map((result) => result.exitCode === 0));

/** A container as `podman inspect` reports it: the settings the engine actually applied. */
export interface InspectedContainer {
  Id: string;
  Config: {
    Env: string[];
    Labels: Record<string, string>;
    WorkingDir: string;
    User: string;
    Healthcheck?: { Test: string[] };
  };
  Mounts: Array<{ Type: string; Name?: string; Destination: string; RW: boolean }>;
  HostConfig: { Tmpfs?: Record<string, string>; RestartPolicy?: { Name: string } };
}

export const podmanInspect = (name: string) =>
  run(["podman", "inspect", name]).pipe(
    Effect.map((result) => (JSON.parse(result.stdout) as InspectedContainer[])[0]!),
  );

/** A Podman secret as podman itself reports it: `undefined` when there is none. */
export const podmanSecret = (name: string) =>
  run(["podman", "secret", "inspect", "--showsecret", name]).pipe(
    Effect.map((result) => {
      if (result.exitCode !== 0) return undefined;
      const [entry] = JSON.parse(result.stdout) as Array<{
        ID: string;
        SecretData: string;
        Spec: { Labels?: Record<string, string> };
      }>;
      return { id: entry!.ID, data: entry!.SecretData, labels: entry!.Spec.Labels ?? {} };
    }),
  );

/** The tags `pnpm lint:tests` requires: the provider, the resource kind, and that the test runs on this machine. */
export const tags = (kind: string) => ["provider:quadlet", `provider:quadlet:${kind}`, "local"];
