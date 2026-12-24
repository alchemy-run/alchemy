import { type ChildProcessByStdio, spawn } from "node:child_process";
import * as readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import * as Cause from "effect/Cause";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import packageJson from "../../package.json" with { type: "json" };
import {
  compareVersions,
  coordinatorCli,
  globalDir,
  GlobalInstallError,
  installedVersion,
  installGlobal,
} from "../Util/GlobalInstall.ts";
import { getVault, type Vault, VaultError, type VaultRead } from "./Vault.ts";

/**
 * One message as one line. `JSON.stringify` leaves U+2028 and U+2029 raw,
 * and `readline` ends a line at them, which would split a message in two.
 */
const frame = (message: unknown) =>
  JSON.stringify(message).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");

/**
 * How a project's copy of alchemy reaches the coordinator: it starts
 * `alchemy profile serve --stdio` from the global install and exchanges JSON
 * lines with it, one request and one response per line:
 *
 * ```
 * → {"id":0,"op":"hello","protocol":1,"version":"2.0.0-beta.89"}
 * ← {"id":0,"ok":true,"result":{"protocols":[1],"version":"2.0.0-beta.89"}}
 * → {"id":1,"op":"read","key":"profiles/testing/cloudflare.json"}
 * ← {"id":1,"ok":true,"result":{"_tag":"Found","text":"{…}"}}
 * ```
 *
 * The protocol is plain JSON, versioned on its own, so the two copies never
 * share code, `effect` or provider schemas: the coordinator stores documents
 * and the copy that uses them decodes them. There is no socket and no
 * daemon: the coordinator lives as long as the process that started it.
 */
export const PROTOCOL = 1;

/** Protocols this copy serves, newest last. */
export const SERVED_PROTOCOLS: ReadonlyArray<number> = [1];

type Request =
  | { readonly op: "hello"; readonly protocol: number; readonly version: string }
  | { readonly op: "list"; readonly dir: string }
  | { readonly op: "read"; readonly key: string }
  | { readonly op: "write"; readonly key: string; readonly text: string }
  | { readonly op: "remove"; readonly key: string; readonly recursive?: boolean }
  | { readonly op: "rename"; readonly from: string; readonly to: string }
  | { readonly op: "makeDirectory"; readonly dir: string };

type Response =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: { readonly message: string } };

interface Connection {
  readonly child: ChildProcessByStdio<Writable, Readable, null>;
  readonly pending: Map<number, (response: Response) => void>;
  /** Its output ended: it answers nothing more, even before its exit is seen. */
  closed: boolean;
  nextId: number;
}

class ConnectError extends Data.TaggedError("ConnectError")<{
  readonly message: string;
  /** The coordinator answered, but with no protocol this copy speaks. */
  readonly protocols?: ReadonlyArray<number>;
}> {}

const start = (home: string): Connection => {
  // The home this copy read, absolute, since the child starts elsewhere.
  // Never a JSON log format: it would wrap the protocol's stdout lines.
  // oxlint-disable-next-line node/no-process-env -- the coordinator gets the whole environment
  const env: NodeJS.ProcessEnv = { ...process.env, ALCHEMY_HOME: home };
  delete env.ALCHEMY_LOG_FORMAT;
  const child = spawn(process.execPath, [coordinatorCli(home), "profile", "serve", "--stdio"], {
    // From the global install, so its launcher runs the coordinator itself
    // rather than handing off to the project the caller is in.
    cwd: globalDir(home),
    stdio: ["pipe", "pipe", "inherit"],
    env,
    windowsHide: true,
  });
  const connection: Connection = { child, pending: new Map(), nextId: 0, closed: false };
  // Writing to a coordinator that died is reported by its closed output.
  child.stdin.on("error", () => {});
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let response: Response;
    try {
      response = JSON.parse(line);
    } catch {
      return;
    }
    if (!Predicate.isObject(response) || typeof response.id !== "number") return;
    const resolve = connection.pending.get(response.id);
    connection.pending.delete(response.id);
    resolve?.(response);
    idle(connection);
  });
  const failAll = (message: string) => {
    for (const [id, resolve] of connection.pending) {
      resolve({ id, ok: false, error: { message } });
    }
    connection.pending.clear();
  };
  child.on("error", (error) =>
    failAll(`Could not start the alchemy coordinator: ${error.message}`),
  );
  // On the end of its output, not its exit: the exit can come before the
  // last response line has been read.
  lines.on("close", () => {
    connection.closed = true;
    const { exitCode, signalCode } = child;
    failAll(`The alchemy coordinator exited (${signalCode ?? `code ${exitCode ?? "unknown"}`}).`);
  });
  idle(connection);
  return connection;
};

/**
 * Let this process exit while the coordinator waits for its next request;
 * hold it open while one is in flight. The coordinator exits when its stdin
 * closes.
 */
const idle = (connection: Connection) => {
  const busy = connection.pending.size > 0;
  for (const handle of [connection.child, connection.child.stdin, connection.child.stdout]) {
    const refable = handle as unknown as { ref?: () => void; unref?: () => void };
    if (busy) refable.ref?.();
    else refable.unref?.();
  }
};

const send = (connection: Connection, request: Request) =>
  new Promise<Response>((resolve) => {
    const id = connection.nextId++;
    connection.pending.set(id, resolve);
    idle(connection);
    if (connection.closed) {
      connection.pending.delete(id);
      resolve({ id, ok: false, error: { message: "The alchemy coordinator is not running." } });
      return;
    }
    connection.child.stdin.write(`${frame({ id, ...request })}\n`);
  });

const hello = async (connection: Connection) => {
  const response = await send(connection, {
    op: "hello",
    protocol: PROTOCOL,
    version: packageJson.version,
  });
  if (!response.ok) throw new ConnectError({ message: response.error.message, protocols: [] });
  const result = response.result as { protocols?: ReadonlyArray<number>; version?: string };
  const protocols = result.protocols ?? [];
  if (!protocols.includes(PROTOCOL)) {
    throw new ConnectError({
      message: `The alchemy coordinator (${result.version ?? "unknown version"}) speaks protocol ${protocols.join(", ") || "none"}, this copy speaks ${PROTOCOL}.`,
      protocols,
    });
  }
};

const ownPeers = (): Record<string, string> =>
  (packageJson as { peerDependencies?: Record<string, string> }).peerDependencies ?? {};

/**
 * Connect, setting up or upgrading the coordinator on the way:
 *
 * - none installed: install this copy's version;
 * - it speaks only older protocols (or none, predating the coordinator):
 *   upgrade it to this copy's version, never to an older one;
 * - it speaks only newer protocols: this copy is too old, so ask the user to
 *   upgrade the project.
 */
const connect = async (home: string): Promise<Connection> => {
  const install = (reason: "setup" | "upgrade") =>
    installGlobal({ home, version: packageJson.version, peers: ownPeers(), reason });
  if (installedVersion(home) === undefined) install("setup");
  const attempt = async () => {
    const connection = start(home);
    try {
      await hello(connection);
      return connection;
    } catch (error) {
      connection.child.kill();
      throw error;
    }
  };
  try {
    return await attempt();
  } catch (error) {
    const protocols = error instanceof ConnectError ? (error.protocols ?? []) : [];
    const newest = Math.max(0, ...protocols);
    const installed = installedVersion(home);
    if (newest > PROTOCOL) {
      throw new Error(
        `${(error as Error).message} Upgrade alchemy in this project to use your profiles.`,
      );
    }
    if (installed !== undefined && compareVersions(installed, packageJson.version) >= 0) {
      throw error;
    }
    install("upgrade");
    return await attempt();
  }
};

/**
 * A vault that forwards every call to the coordinator, connecting on the
 * first one. A connection that drops is reopened on the next call.
 */
export const remoteVault = (home: string): Vault => {
  let connection: Promise<Connection> | undefined;
  const call = <A>(request: Request) =>
    Effect.tryPromise({
      try: async () => {
        const reconnect = () => {
          // Forgotten when it fails, so the next call tries again.
          connection = connect(home).catch((error) => {
            connection = undefined;
            throw error;
          });
          return connection;
        };
        let open = await (connection ?? reconnect());
        if (open.closed) open = await reconnect();
        return send(open, request);
      },
      catch: (cause) =>
        new VaultError({
          message:
            cause instanceof GlobalInstallError
              ? `Could not set up the alchemy coordinator: ${cause.message}`
              : cause instanceof Error
                ? cause.message
                : String(cause),
          cause,
        }),
    }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed(response.result as A)
          : Effect.fail(new VaultError({ message: response.error.message })),
      ),
    );
  return {
    list: (dir) => call({ op: "list", dir }),
    read: (key) => call<VaultRead>({ op: "read", key }),
    write: (key, text) => call({ op: "write", key, text }),
    remove: (key, options) => call({ op: "remove", key, recursive: options?.recursive }),
    rename: (from, to) => call({ op: "rename", from, to }),
    makeDirectory: (dir) => call({ op: "makeDirectory", dir }),
  };
};

const handle = (vault: Vault, request: Request): Effect.Effect<unknown, VaultError> => {
  switch (request.op) {
    case "hello":
      return Effect.succeed({ protocols: SERVED_PROTOCOLS, version: packageJson.version });
    case "list":
      return vault.list(request.dir);
    case "read":
      return vault.read(request.key);
    case "write":
      return vault.write(request.key, request.text);
    case "remove":
      return vault.remove(request.key, { recursive: request.recursive });
    case "rename":
      return vault.rename(request.from, request.to);
    case "makeDirectory":
      return vault.makeDirectory(request.dir);
    default:
      return Effect.fail(
        new VaultError({ message: `Unknown request '${(request as { op: string }).op}'.` }),
      );
  }
};

/**
 * Serve the coordinator's vault on stdin/stdout until stdin closes. Anything
 * else that writes to stdout is moved to stderr, so it can't corrupt the
 * protocol.
 */
export const serve: Effect.Effect<
  void,
  never,
  FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
> = Effect.gen(function* () {
  const vault = yield* getVault;
  const context = yield* Effect.context<never>();
  const run = Effect.runPromiseExitWith(context);
  const out = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
  const respond = (response: Response) => out(`${frame(response)}\n`);
  yield* Effect.callback<void>((resume) => {
    const lines = readline.createInterface({ input: process.stdin });
    const inFlight = new Set<Promise<void>>();
    lines.on("line", (line) => {
      let request: Request & { readonly id: number };
      try {
        request = JSON.parse(line);
      } catch {
        return;
      }
      // Every request gets an answer, a defect or an interruption included,
      // so a caller never waits on one that crashed.
      const done = run(handle(vault, request)).then((exit) => {
        if (Exit.isSuccess(exit)) {
          respond({ id: request.id, ok: true, result: exit.value ?? null });
        } else {
          const error = Cause.squash(exit.cause);
          respond({
            id: request.id,
            ok: false,
            error: {
              message: Predicate.hasProperty(error, "message")
                ? String(error.message)
                : String(error),
            },
          });
        }
        inFlight.delete(done);
      });
      inFlight.add(done);
    });
    lines.on("close", () => {
      void Promise.all(inFlight).then(() => resume(Effect.void));
    });
  });
});
