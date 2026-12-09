import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

/**
 * Run a command on this machine and return its exit code and output, read out
 * of band of the provider. `env` is added to this process's environment.
 */
export const run = (argv: ReadonlyArray<string>, env?: Record<string, string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const result = yield* spawner
      .spawn(
        ChildProcess.make(argv[0]!, argv.slice(1), {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          ...(env === undefined ? {} : { env, extendEnv: true }),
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
        Effect.scoped,
      );
    return {
      exitCode: Number(result.exitCode),
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim(),
    };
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
const InspectedContainer = Schema.Struct({
  Id: Schema.String,
  Config: Schema.Struct({
    Env: Schema.Array(Schema.String),
    Labels: Schema.Record(Schema.String, Schema.String),
    WorkingDir: Schema.String,
    User: Schema.String,
    Healthcheck: Schema.optional(Schema.Struct({ Test: Schema.Array(Schema.String) })),
    StartupHealthCheck: Schema.optional(Schema.Struct({ Test: Schema.Array(Schema.String) })),
    StopSignal: Schema.optional(Schema.String),
    StopTimeout: Schema.optional(Schema.Number),
    // An array when the container sets one, `null` when the image has none.
    Entrypoint: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
    Annotations: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    Timezone: Schema.optional(Schema.String),
    Umask: Schema.optional(Schema.String),
    ExposedPorts: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  Mounts: Schema.Array(
    Schema.Struct({
      Type: Schema.String,
      Name: Schema.optional(Schema.String),
      Destination: Schema.String,
      RW: Schema.Boolean,
    }),
  ),
  HostConfig: Schema.Struct({
    Tmpfs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    RestartPolicy: Schema.optional(Schema.Struct({ Name: Schema.String })),
    Ulimits: Schema.optional(
      Schema.Array(
        Schema.Struct({ Name: Schema.String, Soft: Schema.Number, Hard: Schema.Number }),
      ),
    ),
    ShmSize: Schema.optional(Schema.Number),
    PidsLimit: Schema.optional(Schema.Number),
    Init: Schema.optional(Schema.Boolean),
    ReadonlyRootfs: Schema.optional(Schema.Boolean),
    LogConfig: Schema.optional(
      Schema.Struct({ Type: Schema.String, Tag: Schema.optional(Schema.String) }),
    ),
  }),
});
export type InspectedContainer = typeof InspectedContainer.Type;

const decodeContainers = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.NonEmptyArray(InspectedContainer)),
);

export const podmanInspect = (name: string) =>
  run(["podman", "inspect", name]).pipe(
    Effect.flatMap((result) => decodeContainers(result.stdout)),
    Effect.map(([container]) => container),
  );

/** `podman <kind> inspect` for a network, volume or pod: the settings the engine actually applied, `undefined` when there is none. */
const InspectedNetwork = Schema.Struct({
  name: Schema.String,
  driver: Schema.String,
  internal: Schema.Boolean,
  dns_enabled: Schema.Boolean,
  ipv6_enabled: Schema.Boolean,
  labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  options: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  subnets: Schema.Array(
    Schema.Struct({
      subnet: Schema.String,
      gateway: Schema.optional(Schema.String),
      lease_range: Schema.optional(
        Schema.Struct({ start_ip: Schema.String, end_ip: Schema.String }),
      ),
    }),
  ),
});

const InspectedVolume = Schema.Struct({
  Name: Schema.String,
  Driver: Schema.String,
  Labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  Options: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const InspectedPod = Schema.Struct({
  Name: Schema.String,
  ExitPolicy: Schema.String,
  Labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  InfraConfig: Schema.Struct({ HostAdd: Schema.NullOr(Schema.Array(Schema.String)) }),
});

const inspected = <S extends Schema.Top & { readonly DecodingServices: never }>(
  kind: "network" | "volume" | "pod",
  schema: S,
) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.NonEmptyArray(schema)));
  return (name: string) =>
    run(["podman", kind, "inspect", name]).pipe(
      Effect.flatMap((result) =>
        result.exitCode !== 0
          ? Effect.succeed(undefined)
          : decode(result.stdout).pipe(Effect.map(([entry]) => entry)),
      ),
    );
};

export const podmanNetwork = inspected("network", InspectedNetwork);
export const podmanVolume = inspected("volume", InspectedVolume);
export const podmanPod = inspected("pod", InspectedPod);

const InspectedSecret = Schema.Array(
  Schema.Struct({
    ID: Schema.String,
    SecretData: Schema.String,
    Spec: Schema.Struct({
      Labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      Driver: Schema.Struct({
        Name: Schema.String,
        Options: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      }),
    }),
  }),
);

const decodeSecrets = Schema.decodeUnknownEffect(Schema.fromJsonString(InspectedSecret));

/** A Podman secret as podman itself reports it: `undefined` when there is none. */
export const podmanSecret = (name: string) =>
  run(["podman", "secret", "inspect", "--showsecret", name]).pipe(
    Effect.flatMap((result) =>
      result.exitCode !== 0
        ? Effect.succeed(undefined)
        : decodeSecrets(result.stdout).pipe(
            Effect.map(([entry]) =>
              entry === undefined
                ? undefined
                : {
                    id: entry.ID,
                    data: entry.SecretData,
                    labels: entry.Spec.Labels ?? {},
                    driver: entry.Spec.Driver.Name,
                    driverOptions: entry.Spec.Driver.Options ?? {},
                  },
            ),
          ),
    ),
  );

/** The tags `pnpm lint:tests` requires: the provider, the resource kind, and that the test runs on this machine. */
export const tags = (kind: string) => ["provider:quadlet", `provider:quadlet:${kind}`, "local"];
