import { writeFileAtomic } from "alchemy/Util/AtomicFile";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as RcMap from "effect/RcMap";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

/**
 * A machine Quadlet files are written to, reached with the system `ssh`.
 * Connection metadata only, never credentials: authentication comes from the
 * user's agent and `~/.ssh/config`, the way `Docker.Context` reaches a remote engine.
 */
export interface QuadletHost {
  /** Host name or IP address. */
  address: string;
  /** Login user. @default the user `ssh` resolves from its configuration */
  user?: string;
  /** SSH port. @default 22 */
  port?: number;
  /**
   * `known_hosts` lines that pin the host key. Without them `ssh` uses the
   * user's own `known_hosts` and trusts a new host on first use.
   */
  knownHosts?: string;
  /**
   * An `ssh_config` file for this connection: identity files, `ProxyJump`,
   * and the like. Passed as `ssh -F`.
   */
  configFile?: string;
}

/** The machine that runs the deploy, or a host reached over SSH: `ssh://user@host:port`, `user@host`, or an object. */
export type HostInput = string | QuadletHost;

/** A transport failed: `ssh` could not connect, or a command could not be run. */
export class QuadletHostError extends Data.TaggedError("QuadletHostError")<{
  readonly host: string;
  readonly message: string;
  readonly command?: string;
  /** The error that caused this one, when there is one. */
  readonly cause?: unknown;
  /** `connect` when `ssh` could not reach or authenticate to the host: the only failure worth retrying. */
  readonly reason?: "connect";
}> {}

/** Independent reads and observations run this many at a time: one SSH connection carries them, and sshd allows 10 sessions per connection. */
export const QUADLET_CONCURRENCY = 4;

/** Parse `ssh://user@host:port` or `user@host[:port]` into its parts. */
const parseHostString = (value: string): QuadletHost => {
  const rest = value.replace(/^ssh:\/\//, "").replace(/\/$/, "");
  const at = rest.lastIndexOf("@");
  const user = at < 0 ? undefined : rest.slice(0, at);
  const hostPort = at < 0 ? rest : rest.slice(at + 1);
  const bracketed = /^\[(.+)\](?::(\d+))?$/.exec(hostPort);
  if (bracketed) {
    return {
      address: bracketed[1]!,
      ...(user ? { user } : {}),
      ...(bracketed[2] ? { port: Number(bracketed[2]) } : {}),
    };
  }
  const colon = hostPort.lastIndexOf(":");
  const single = colon >= 0 && hostPort.indexOf(":") === colon;
  return {
    address: single ? hostPort.slice(0, colon) : hostPort,
    ...(user ? { user } : {}),
    ...(single ? { port: Number(hostPort.slice(colon + 1)) } : {}),
  };
};

/** The host as persisted: the same machine always normalizes to the same value, `undefined` meaning this one. */
export const normalizeHost = (host: HostInput | undefined): QuadletHost | undefined => {
  if (host === undefined) return undefined;
  const parsed = typeof host === "string" ? parseHostString(host) : host;
  return {
    address: parsed.address,
    ...(parsed.user !== undefined ? { user: parsed.user } : {}),
    ...(parsed.port !== undefined ? { port: parsed.port } : {}),
    ...(parsed.knownHosts !== undefined ? { knownHosts: parsed.knownHosts } : {}),
    ...(parsed.configFile !== undefined ? { configFile: parsed.configFile } : {}),
  };
};

/** What identifies a machine: a change to it moves the unit, so the resource is replaced. */
export const hostIdentity = (host: HostInput | undefined): string => {
  const normalized = normalizeHost(host);
  return normalized === undefined
    ? "local"
    : `${normalized.user ?? ""}@${normalized.address}:${normalized.port ?? 22}`;
};

export const describeHost = (host: QuadletHost | undefined) =>
  host === undefined ? "localhost" : (host.user ? `${host.user}@` : "") + host.address;

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Where Quadlet files are written and `systemctl` and `podman` run. */
export interface Transport {
  readonly host: QuadletHost | undefined;
  /** Run a command. A non-zero exit is a result; only a failure to run it is an error. */
  readonly exec: (
    argv: ReadonlyArray<string>,
    options?: { readonly stdin?: string | Uint8Array },
  ) => Effect.Effect<ExecResult, QuadletHostError>;
  readonly readFileIfPresent: (file: string) => Effect.Effect<string | undefined, QuadletHostError>;
  /** Write through a temporary file and a rename, creating the directory. */
  readonly writeFileAtomic: (
    file: string,
    content: string,
    mode: number,
  ) => Effect.Effect<void, QuadletHostError>;
  readonly remove: (file: string) => Effect.Effect<void, QuadletHostError>;
  /** The login user's home directory on that machine. */
  readonly home: Effect.Effect<string, QuadletHostError>;
  /** The login user's name on that machine. */
  readonly user: Effect.Effect<string, QuadletHostError>;
}

/** Single-quote a word for a POSIX shell. */
export const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** A user manager needs `XDG_RUNTIME_DIR`, which a non-login SSH command does not get. */
const REMOTE_PREFIX = 'export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; ';

const READ_SCRIPT = 'if [ -e "$1" ]; then cat -- "$1"; else exit 3; fi';
const WRITE_SCRIPT =
  'mkdir -p -- "$(dirname -- "$1")" && tmp="$1.$$.tmp" && cat > "$tmp" && chmod "$2" "$tmp" && mv -- "$tmp" "$1"';

const NOT_FOUND = 3;

/** Services every transport runs on, captured when the provider is built. */
export const makeTransports = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const spawn = (
    host: QuadletHost | undefined,
    bin: string,
    args: ReadonlyArray<string>,
    stdin: string | Uint8Array | undefined,
  ): Effect.Effect<ExecResult, QuadletHostError> =>
    spawner
      .spawn(
        ChildProcess.make(bin, [...args], {
          stdin:
            stdin === undefined
              ? "ignore"
              : Stream.fromEffect(
                  Effect.sync(() =>
                    typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin,
                  ),
                ),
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
        Effect.scoped,
        Effect.map((result): ExecResult => ({ ...result, exitCode: Number(result.exitCode) })),
        Effect.mapError(
          (cause) =>
            new QuadletHostError({
              host: describeHost(host),
              command: bin,
              message: `Failed to run \`${bin}\`: ${String(cause)}`,
              cause,
            }),
        ),
        Effect.withSpan("quadlet.host.spawn", {
          attributes: { bin, host: describeHost(host) },
        }),
      );

  const toHostError = (host: QuadletHost | undefined, command: string) => (cause: unknown) =>
    new QuadletHostError({ host: describeHost(host), command, message: String(cause), cause });

  const failed = (
    host: QuadletHost | undefined,
    command: string,
    result: ExecResult,
    reason?: "connect",
  ) =>
    new QuadletHostError({
      host: describeHost(host),
      command,
      message: `\`${command}\` exited ${result.exitCode}: ${result.stderr.trim() || result.stdout.trim() || "no output"}`,
      ...(reason ? { reason } : {}),
    });

  /** A result that must have exited 0 (or satisfy `accept`): the host-level twin of `command`. */
  const expectExit = (
    host: QuadletHost | undefined,
    label: string,
    result: ExecResult,
    accept: (result: ExecResult) => boolean = (r) => r.exitCode === 0,
  ): Effect.Effect<ExecResult, QuadletHostError> =>
    accept(result) ? Effect.succeed(result) : Effect.fail(failed(host, label, result));

  /** The deploying machine. */
  const local: Transport = {
    host: undefined,
    exec: (argv, options) => spawn(undefined, argv[0]!, argv.slice(1), options?.stdin),
    readFileIfPresent: (file) =>
      fs.readFileString(file).pipe(
        Effect.map((content): string | undefined => content),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        Effect.mapError(toHostError(undefined, `read ${file}`)),
      ),
    writeFileAtomic: (file, content, mode) =>
      fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
        Effect.flatMap(() => writeFileAtomic(fs, file, content, mode)),
        Effect.mapError(toHostError(undefined, `write ${file}`)),
      ),
    remove: (file) =>
      fs.remove(file, { force: true }).pipe(Effect.mapError(toHostError(undefined, `rm ${file}`))),
    home: Config.String("HOME").pipe(
      Effect.mapError(
        () =>
          new QuadletHostError({
            host: "localhost",
            message: "HOME is not set, so the user's Quadlet directory cannot be located.",
          }),
      ),
    ),
    user: Effect.suspend(() =>
      spawn(undefined, "id", ["-un"], undefined).pipe(Effect.map((result) => result.stdout.trim())),
    ),
  };

  /**
   * A host over SSH. One multiplexed connection serves every call until the
   * scope closes, and its control socket lives in a short temporary directory
   * because a Unix socket path is capped near 108 bytes.
   */
  const ssh = Effect.fn("quadlet.ssh")(function* (host: QuadletHost) {
    const dir = yield* Effect.acquireRelease(
      fs.makeTempDirectory({ prefix: "aqd-" }).pipe(Effect.mapError(toHostError(host, "mkdtemp"))),
      (directory) =>
        spawn(
          host,
          "ssh",
          [
            ...baseArgs(host, directory, host.knownHosts !== undefined),
            "-O",
            "exit",
            destination(host),
          ],
          undefined,
        ).pipe(
          // Teardown is best effort: the master may already be gone with its connection.
          Effect.ignore,
          Effect.andThen(fs.remove(directory, { recursive: true, force: true })),
          Effect.ignore,
        ),
    );
    if (host.knownHosts !== undefined) {
      yield* fs
        .writeFileString(path.join(dir, "known_hosts"), `${host.knownHosts.trim()}\n`)
        .pipe(Effect.mapError(toHostError(host, "known_hosts")));
    }
    const args = baseArgs(host, dir, host.knownHosts !== undefined);

    const exec: Transport["exec"] = (argv, options) => {
      const script = REMOTE_PREFIX + argv.map(shellQuote).join(" ");
      return spawn(
        host,
        "ssh",
        [...args, destination(host), `sh -c ${shellQuote(script)}`],
        options?.stdin,
      ).pipe(
        // `ssh` itself exits 255 when it could not connect or authenticate.
        Effect.flatMap((result) =>
          result.exitCode === 255
            ? Effect.fail(failed(host, `ssh ${destination(host)}`, result, "connect"))
            : Effect.succeed(result),
        ),
        // A connect failure means the command never ran, so running it again is safe.
        // Bounded: two retries add about 1.5s, and each attempt waits at most ConnectTimeout.
        Effect.retry({
          while: (error) => error.reason === "connect",
          schedule: Schedule.exponential("500 millis"),
          times: CONNECT_RETRIES,
        }),
      );
    };

    const run = (script: string, positional: ReadonlyArray<string>, stdin?: string) =>
      exec(["sh", "-c", script, "sh", ...positional], { stdin });

    const transport: Transport = {
      host,
      exec,
      readFileIfPresent: (file) =>
        run(READ_SCRIPT, [file]).pipe(
          Effect.flatMap((result) =>
            result.exitCode === NOT_FOUND
              ? Effect.succeed<string | undefined>(undefined)
              : expectExit(host, `read ${file}`, result).pipe(
                  Effect.map((ok): string | undefined => ok.stdout),
                ),
          ),
        ),
      writeFileAtomic: (file, content, mode) =>
        run(WRITE_SCRIPT, [file, mode.toString(8)], content).pipe(
          Effect.flatMap((result) => expectExit(host, `write ${file}`, result)),
          Effect.asVoid,
        ),
      remove: (file) =>
        exec(["rm", "-f", "--", file]).pipe(
          Effect.flatMap((result) => expectExit(host, `rm ${file}`, result)),
          Effect.asVoid,
        ),
      home: run('printf %s "$HOME"', []).pipe(
        Effect.flatMap((result) =>
          expectExit(host, "echo $HOME", result, (r) => r.exitCode === 0 && r.stdout.length > 0),
        ),
        Effect.map((result) => result.stdout),
      ),
      user: exec(["id", "-un"]).pipe(Effect.map((result) => result.stdout.trim())),
    };
    return transport;
  });

  const destination = (host: QuadletHost) =>
    host.user ? `${host.user}@${host.address}` : host.address;

  const baseArgs = (host: QuadletHost, dir: string, pinned: boolean) => [
    ...(host.configFile !== undefined ? ["-F", host.configFile] : []),
    ...(host.port !== undefined ? ["-p", String(host.port)] : []),
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "LogLevel=ERROR",
    "-o",
    pinned ? "StrictHostKeyChecking=yes" : "StrictHostKeyChecking=accept-new",
    ...(pinned ? ["-o", `UserKnownHostsFile=${path.join(dir, "known_hosts")}`] : []),
    "-o",
    "ControlMaster=auto",
    "-o",
    `ControlPath=${path.join(dir, "%C")}`,
    "-o",
    "ControlPersist=60",
  ];

  /**
   * One SSH connection per distinct host, shared by every resource and every
   * lifecycle call that reaches it. A connection closes after it has been idle
   * for {@link CONNECTION_IDLE}, or when the layer's scope closes.
   */
  const connections = yield* RcMap.make({
    lookup: flow(hostOf, ssh),
    idleTimeToLive: CONNECTION_IDLE,
  });

  /**
   * Open the transport for a host, for the life of the surrounding scope.
   * `undefined` is the machine that runs the deploy.
   */
  const open = (
    host: HostInput | undefined,
  ): Effect.Effect<Transport, QuadletHostError, Scope.Scope> => {
    const normalized = normalizeHost(host);
    return normalized === undefined
      ? Effect.succeed(local)
      : RcMap.get(connections, keyOf(normalized));
  };

  /** Run `body` against a host. The connection stays open for the next caller. */
  const use = <A, E, R>(
    host: HostInput | undefined,
    body: (transport: Transport) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | QuadletHostError, R> =>
    open(host).pipe(Effect.flatMap(body), Effect.scoped);

  return { open, use } satisfies Transports;
});

/** How long an unused SSH connection is kept: under `ControlPersist`, so the master is still there for a reuse. */
const CONNECTION_IDLE = "30 seconds";

/** Retries of a command whose `ssh` could not connect. */
const CONNECT_RETRIES = 2;

/** What identifies a connection: every field `ssh` is invoked with. Structural, so two resources on one host share it. */
class HostKey extends Data.Class<{
  readonly address: string;
  readonly user: string | undefined;
  readonly port: number | undefined;
  readonly knownHosts: string | undefined;
  readonly configFile: string | undefined;
}> {}

const keyOf = (host: QuadletHost) =>
  new HostKey({
    address: host.address,
    user: host.user,
    port: host.port,
    knownHosts: host.knownHosts,
    configFile: host.configFile,
  });

const hostOf = (key: HostKey): QuadletHost => ({
  address: key.address,
  ...(key.user !== undefined ? { user: key.user } : {}),
  ...(key.port !== undefined ? { port: key.port } : {}),
  ...(key.knownHosts !== undefined ? { knownHosts: key.knownHosts } : {}),
  ...(key.configFile !== undefined ? { configFile: key.configFile } : {}),
});

/** How the providers reach the machines their files live on. */
export interface Transports {
  /** The transport for a host, held until the surrounding scope closes. */
  readonly open: (
    host: HostInput | undefined,
  ) => Effect.Effect<Transport, QuadletHostError, Scope.Scope>;
  /** Run `body` against a host's transport. */
  readonly use: <A, E, R>(
    host: HostInput | undefined,
    body: (transport: Transport) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | QuadletHostError, R>;
}

/**
 * The transports every Quadlet provider shares, so one SSH connection per host
 * serves a whole deploy instead of one per resource and call.
 */
export class QuadletTransports extends Context.Service<QuadletTransports, Transports>()(
  "Quadlet.Transports",
) {
  static readonly layer = Layer.effect(QuadletTransports, makeTransports);
}
