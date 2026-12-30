/**
 * Services the global install (`~/.alchemy/global`, the coordinator) serves
 * to every other copy of alchemy: profiles today, anything that must live in
 * one place for every project tomorrow.
 *
 * A service is a named, versioned `effect/rpc` group:
 *
 * ```ts
 * export const Profiles = Global.service("alchemy/Profiles", 1, RpcGroup.make(
 *   Rpc.make("read", { payload: { key: Schema.String }, success: VaultRead, error: GlobalError }),
 * ));
 *
 * // a project's copy
 * const profiles = yield* Global.client(Profiles, home);
 * yield* profiles.read({ key });
 *
 * // the coordinator: `alchemy global serve --stdio`
 * yield* Global.serve([Global.implement(Profiles, handlers)]);
 * ```
 *
 * The caller starts the coordinator from the global install and speaks to it
 * over its stdin and stdout, as NDJSON. There is no socket and no daemon: it
 * lives as long as the process that started it. The two copies are usually
 * different versions, so everything that crosses is a schema, and each
 * service is versioned on its own: the coordinator says which versions of
 * each it serves, and a caller missing its version upgrades the coordinator,
 * or is told to upgrade itself.
 */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { Rpc, RpcClient, RpcClientError, RpcGroup, RpcSerialization, RpcServer } from "effect/rpc";
import type { FromServerEncoded, RequestId } from "effect/rpc/RpcMessage";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import packageJson from "../../package.json" with { type: "json" };
import {
  compareVersions,
  coordinatorCli,
  globalDir,
  GlobalInstallError,
  installedVersion,
  installGlobal,
} from "../Util/GlobalInstall.ts";

/** A failure a global service reports, or one reaching it. */
export class GlobalError extends Schema.TaggedError<GlobalError>()("GlobalError", {
  message: Schema.String,
}) {}

export interface Service<Rpcs extends Rpc.Any> {
  /** Unique across every service, e.g. `alchemy/Profiles`. */
  readonly name: string;
  /** Bumped only when a change breaks callers; adding an optional field doesn't. */
  readonly version: number;
  readonly rpcs: RpcGroup.RpcGroup<Rpcs>;
}

export const service = <Rpcs extends Rpc.Any>(
  name: string,
  version: number,
  rpcs: RpcGroup.RpcGroup<Rpcs>,
): Service<Rpcs> => ({ name, version, rpcs });

/** On the wire every call is `<service>@<version>.<call>`. */
const prefixOf = (service: Service<any>) => `${service.name}@${service.version}.`;

/** The one call every coordinator answers, whatever it serves. Never changes. */
const Hello = Rpc.make("alchemy/Global.hello", {
  payload: { version: Schema.String },
  success: Schema.Struct({
    version: Schema.String,
    services: Schema.Record(Schema.String, Schema.Array(Schema.Number)),
  }),
});
const Handshake = RpcGroup.make(Hello);

/** A service's handlers, ready to serve. */
export interface Implementation {
  readonly service: Service<any>;
  readonly layer: Layer.Layer<any, never, never>;
}

export const implement = <Rpcs extends Rpc.Any, const Handlers extends RpcGroup.HandlersFrom<Rpcs>>(
  service: Service<Rpcs>,
  handlers: Handlers,
): Implementation => {
  const prefix = prefixOf(service);
  const prefixed = Object.fromEntries(
    Object.entries(handlers).map(([tag, handler]) => [`${prefix}${tag}`, handler]),
  );
  return {
    service,
    layer: service.rpcs.prefix(prefix).toLayer(prefixed as never) as Layer.Layer<any>,
  };
};

/**
 * Serve `implementations` on stdin/stdout until stdin closes. Anything else
 * that writes to stdout is moved to stderr, so it can't corrupt the protocol.
 */
export const serve = (implementations: ReadonlyArray<Implementation>) =>
  Effect.gen(function* () {
    const out = process.stdout.write.bind(process.stdout);
    process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
    const services: Record<string, ReadonlyArray<number>> = {};
    for (const { service } of implementations) {
      services[service.name] = [...(services[service.name] ?? []), service.version];
    }
    const group = Handshake.merge(
      ...implementations.map(({ service }) => service.rpcs.prefix(prefixOf(service))),
    );
    // Resolved once stdin has ended and every answer is written.
    const answered = Deferred.makeUnsafe<void>();
    const stdio = Stdio.make({
      args: Effect.succeed([]),
      stdin: Stream.fromAsyncIterable(process.stdin as AsyncIterable<Uint8Array>, (cause) =>
        GlobalError.make({ message: String(cause) }),
      ).pipe(Stream.orDie),
      stdout: () =>
        Sink.forEach((chunk: string | Uint8Array) => Effect.sync(() => void out(chunk))).pipe(
          Sink.ensuring(Deferred.succeed(answered, undefined)),
        ),
      stderr: () => Sink.forEach((chunk) => Effect.sync(() => void process.stderr.write(chunk))),
    });
    const handlers = Layer.mergeAll(
      Handshake.toLayer({
        "alchemy/Global.hello": () => Effect.succeed({ version: packageJson.version, services }),
      }),
      ...implementations.map(({ layer }) => layer),
    );
    // Once stdin ends the stdio protocol answers what is in flight, then
    // would stop by interrupting the fiber that built its layer, which has
    // finished by then: stop it here instead.
    yield* RpcServer.make(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          handlers,
          RpcServer.layerProtocolStdio().pipe(
            Layer.provide(RpcSerialization.layerNdjson),
            Layer.provide(Layer.succeed(Stdio.Stdio, stdio)),
          ),
        ),
      ),
      Effect.scoped,
      Effect.raceFirst(Deferred.await(answered)),
    );
  });

/** A running coordinator, and the one protocol every client of it shares. */
interface Connection {
  readonly child: ChildProcessByStdio<Writable, Readable, null>;
  readonly scope: Scope.Closeable;
  readonly protocol: RpcClient.Protocol["Service"];
  readonly nextId: () => RequestId;
  readonly hello: typeof Hello.successSchema.Type;
  /** Its output ended: it answers nothing more. */
  closed: boolean;
}

const exited = (child: Connection["child"]) =>
  `The alchemy coordinator exited (${child.signalCode ?? `code ${child.exitCode ?? "unknown"}`}).`;

/** The client side of the coordinator's stdio: requests in, responses out. */
const childProtocol = (child: Connection["child"], onClose: () => void) =>
  RpcClient.Protocol.make(
    Effect.fnUntraced(function* (writeResponse, clientIds) {
      const serialization = RpcSerialization.ndjson;
      const parser = serialization.makeUnsafe();
      const run = Effect.runForkWith(yield* Effect.context<never>());
      const owners = new Map<RequestId, number>();
      const broadcast = (response: FromServerEncoded) => {
        for (const clientId of clientIds) run(writeResponse(clientId, response));
      };
      child.stdout.on("data", (data: Uint8Array) => {
        let responses: ReadonlyArray<FromServerEncoded>;
        try {
          responses = parser.decode(data) as ReadonlyArray<FromServerEncoded>;
        } catch {
          // Not the protocol: a coordinator too old to serve, printing help.
          return;
        }
        for (const response of responses) {
          if (response._tag === "Pong") continue;
          const owner =
            "requestId" in response ? owners.get(response.requestId as RequestId) : undefined;
          if (owner === undefined) broadcast(response);
          else {
            if (response._tag === "Exit") owners.delete(response.requestId as RequestId);
            run(writeResponse(owner, response));
          }
        }
      });
      // On the end of its output, not its exit: the exit can come before the
      // last response has been read.
      const fail = (message: string) => {
        onClose();
        owners.clear();
        broadcast({
          _tag: "ClientProtocolError",
          error: RpcClientError.RpcClientError.make({
            reason: RpcClientError.RpcClientDefect.make({ message, cause: undefined }),
          }),
        });
      };
      child.stdout.on("close", () => fail(exited(child)));
      child.on("error", (error) =>
        fail(`Could not start the alchemy coordinator: ${error.message}`),
      );
      // Writing to a coordinator that died is reported by its closed output.
      child.stdin.on("error", () => {});
      return {
        send: (clientId, request) =>
          Effect.sync(() => {
            if (request._tag === "Request") owners.set(request.id as RequestId, clientId);
            const encoded = parser.encode(request);
            if (encoded !== undefined) child.stdin.write(encoded);
          }),
        supportsAck: true,
        supportsTransferables: false,
        codecFor: serialization.codecFor,
      };
    }),
  );

/**
 * The coordinator and its pipes never hold this process open; a timer does,
 * while a call is in flight. (Bun doesn't keep a pipe it was told to `ref`
 * again after an `unref` in step with the count.)
 */
let inFlight = 0;
let keepAlive: ReturnType<typeof setInterval> | undefined;
const holdOpen = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      // oxlint-disable-next-line effecttsgo/global-timers-in-effect -- an idle timer only keeps the event loop alive; nothing runs on it
      if (inFlight++ === 0) keepAlive = setInterval(() => {}, 2_147_483_647);
    }),
    () => effect,
    () =>
      Effect.sync(() => {
        if (--inFlight === 0) clearInterval(keepAlive);
      }),
  );

const isGlobalError = Schema.is(GlobalError);
const isRpcClientError = Schema.is(RpcClientError.RpcClientError);

const toGlobalError = (error: unknown) =>
  isGlobalError(error)
    ? error
    : GlobalError.make({
        message: isRpcClientError(error)
          ? error.reason.message
          : error instanceof Error
            ? error.message
            : String(error),
      });

const start = (home: string) =>
  Effect.gen(function* () {
    // The home this copy read, absolute, since the child starts elsewhere.
    // Never a JSON log format: it would wrap the protocol's stdout lines.
    // oxlint-disable-next-line node/no-process-env -- the coordinator gets the whole environment
    const env: NodeJS.ProcessEnv = { ...process.env, ALCHEMY_HOME: home };
    delete env.ALCHEMY_LOG_FORMAT;
    const child = spawn(process.execPath, [coordinatorCli(home), "global", "serve", "--stdio"], {
      // From the global install, so its launcher runs the coordinator itself
      // rather than handing off to the project the caller is in.
      cwd: globalDir(home),
      stdio: ["pipe", "pipe", "inherit"],
      env,
      windowsHide: true,
    });
    for (const handle of [child, child.stdin, child.stdout]) {
      (handle as unknown as { unref?: () => void }).unref?.();
    }
    const scope = yield* Scope.make();
    let id = 0;
    const connection = {
      child,
      scope,
      nextId: () => id++ as RequestId,
      closed: false,
    } as Mutable<Connection>;
    connection.protocol = yield* childProtocol(child, () => {
      connection.closed = true;
    }).pipe(Scope.provide(scope));
    const handshake = yield* RpcClient.make(Handshake, {
      generateRequestId: connection.nextId,
    }).pipe(Effect.provideService(RpcClient.Protocol, connection.protocol), Scope.provide(scope));
    connection.hello = yield* handshake["alchemy/Global.hello"]({
      version: packageJson.version,
    }).pipe(
      holdOpen,
      Effect.onError(() => close(connection)),
      Effect.mapError(toGlobalError),
    );
    return connection as Connection;
  });

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const ownPeers = (): Record<string, string> =>
  (packageJson as { peerDependencies?: Record<string, string> }).peerDependencies ?? {};

const install = (home: string, reason: "setup" | "upgrade") =>
  Effect.try({
    try: () => installGlobal({ home, version: packageJson.version, peers: ownPeers(), reason }),
    catch: (cause) =>
      GlobalError.make({
        message: `Could not set up the alchemy coordinator: ${
          cause instanceof GlobalInstallError || cause instanceof Error
            ? cause.message
            : String(cause)
        }`,
      }),
  });

/** Running coordinators, by home. Forgotten when one exits, so the next call starts another. */
const connections = new Map<string, Deferred.Deferred<Connection, GlobalError>>();

const connection = (home: string): Effect.Effect<Connection, GlobalError> =>
  Effect.gen(function* () {
    const cached = connections.get(home);
    if (cached !== undefined) {
      const exit = yield* cached.pipe(Deferred.await, Effect.exit);
      if (Exit.isSuccess(exit) && !exit.value.closed) return exit.value;
      // Another caller may have started the next one already.
      if (connections.get(home) !== cached) return yield* connection(home);
    }
    // Every caller that arrives while this one starts waits for it.
    const pending = Deferred.makeUnsafe<Connection, GlobalError>();
    connections.set(home, pending);
    const exit = yield* Effect.exit(
      Effect.gen(function* () {
        if (installedVersion(home) === undefined) yield* install(home, "setup");
        return yield* start(home);
      }),
    );
    yield* Deferred.done(pending, exit);
    // A failed start is forgotten, so the next call tries again.
    if (Exit.isFailure(exit) && connections.get(home) === pending) connections.delete(home);
    return yield* exit;
  });

/** Stop a coordinator; the next call starts another. */
const close = (open: Connection) =>
  Effect.gen(function* () {
    open.closed = true;
    open.child.kill();
    yield* Scope.close(open.scope, Exit.void);
  });

const offered = (open: Connection, service: Service<any>) =>
  open.hello.services[service.name] ?? [];

/**
 * A coordinator that serves `service`, setting it up or upgrading it on the
 * way:
 *
 * - none installed: install this copy's version;
 * - it serves only older versions of `service` (or none, predating it):
 *   upgrade it to this copy's version, never to an older one;
 * - it serves only newer versions: this copy is too old, so ask the user to
 *   upgrade the project.
 */
const serving = (home: string, service: Service<any>) =>
  Effect.gen(function* () {
    let open = yield* connection(home).pipe(Effect.result);
    if (open._tag === "Success" && offered(open.success, service).includes(service.version)) {
      return open.success;
    }
    const versions = open._tag === "Success" ? offered(open.success, service) : [];
    const describe =
      open._tag === "Success"
        ? `The alchemy coordinator (${open.success.hello.version}) serves ${service.name} ${
            versions.join(", ") || "not at all"
          }, this copy needs ${service.version}.`
        : open.failure.message;
    if (Math.max(0, ...versions) > service.version) {
      return yield* GlobalError.make({
        message: `${describe} Upgrade alchemy in this project to use it.`,
      });
    }
    if (open._tag === "Success") yield* close(open.success);
    const installed = installedVersion(home);
    if (installed !== undefined && compareVersions(installed, packageJson.version) >= 0) {
      return yield* GlobalError.make({ message: describe });
    }
    yield* install(home, "upgrade");
    open = yield* connection(home).pipe(Effect.result);
    if (open._tag === "Failure") return yield* open.failure;
    if (!offered(open.success, service).includes(service.version)) {
      return yield* GlobalError.make({
        message: `The alchemy coordinator (${open.success.hello.version}) does not serve ${service.name} ${service.version}.`,
      });
    }
    return open.success;
  });

/**
 * A client of `service` on the coordinator for `home`, connecting on the
 * first call. A coordinator that exits is started again on the next call.
 */
export const client = <Rpcs extends Rpc.Any>(
  service: Service<Rpcs>,
  home: string,
): RpcClient.RpcClient<Rpcs, GlobalError> => {
  const prefix = prefixOf(service);
  const clients = new WeakMap<Connection, Record<string, (input: unknown) => Effect.Effect<any>>>();
  const call = (tag: string, input: unknown) =>
    Effect.gen(function* () {
      const open = yield* serving(home, service);
      let rpc = clients.get(open);
      if (rpc === undefined) {
        rpc = (yield* RpcClient.make(service.rpcs.prefix(prefix), {
          generateRequestId: open.nextId,
        }).pipe(
          Effect.provideService(RpcClient.Protocol, open.protocol),
          Scope.provide(open.scope),
        )) as unknown as Record<string, (input: unknown) => Effect.Effect<any>>;
        clients.set(open, rpc);
      }
      return yield* rpc[`${prefix}${tag}`]!(input).pipe(holdOpen);
    }).pipe(Effect.mapError(toGlobalError));
  const handlers: Record<string, (input: unknown) => Effect.Effect<any, GlobalError>> = {};
  for (const tag of service.rpcs.requests.keys()) handlers[tag] = (input) => call(tag, input);
  return handlers as unknown as RpcClient.RpcClient<Rpcs, GlobalError>;
};
