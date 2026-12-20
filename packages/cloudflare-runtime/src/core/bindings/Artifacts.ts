import { createHash, randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as ScopedCache from "effect/ScopedCache";
import * as Semaphore from "effect/Semaphore";
import * as Storage from "../globals/Storage.ts";
import { DEFAULT_COMPATIBILITY_DATE } from "../internal/constants.ts";
import {
  formatExtensionModule,
  formatInternalWorkerModules,
} from "../internal/internal-modules.ts";
import { loadInternalWorker } from "../internal/internal-worker.ts";
import { canonicalizeDirectory, withStartupLock } from "../internal/StartupLock.ts";
import * as Plugin from "../Plugin.ts";
import type { BindingHook } from "../PluginContext.ts";
import { makeRemoteBinding } from "../remote-bindings/RemoteBindings.ts";
import { ConfigError } from "../RuntimeError.shared.ts";
import type * as Config from "../workerd/Config.ts";
import * as Workerd from "../workerd/Workerd.ts";
import { GitRelay } from "./artifacts/GitRelay.ts";

export const remote = (binding: string, namespace: string) =>
  makeRemoteBinding({ name: binding, type: "artifacts", namespace }, (service) => ({
    name: binding,
    service,
  }));

export class Artifacts extends Plugin.Service<
  Artifacts,
  {
    bind: (binding: string, namespace: string) => Effect.Effect<Config.Worker_Binding, ConfigError>;
  }
>()("cloudflare-runtime/plugin/Artifacts") {}

/** Serve the namespace from local storage and return loopback Git remotes. */
export const local = (binding: string, namespace: string): BindingHook<Artifacts> =>
  Plugin.use(Artifacts, (plugin) => plugin.api.bind(binding, namespace));

const failure = (cause: unknown) =>
  ConfigError.make({
    subtag: "Artifacts",
    message: `Cannot start local Artifacts: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  });

const moduleName = "cloudflare-runtime:artifacts-wrapped-binding";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

// A namespace owns a Git listener in addition to the SQLite files. Serialize
// the claim with the other storage simulators' startup lock, then keep the
// ownership marker until both workerd and its Git backend have stopped.
const claim = Effect.fn(function* (directory: string, namespace: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const owner = path.join(directory, "owner.pid");
  const port = path.join(directory, "git-port");
  const readNumber = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.map(Number),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(0),
      ),
    );
  return yield* withStartupLock(
    directory,
    Effect.gen(function* () {
      const pid = yield* readNumber(owner);
      if (Number.isSafeInteger(pid) && pid > 0 && isAlive(pid)) {
        return yield* failure(
          `Namespace "${namespace}" is already in use (PID ${pid}). Stop that session first.`,
        );
      }
      const previous = yield* readNumber(port);
      yield* Effect.acquireRelease(fs.writeFileString(owner, String(process.pid)), () =>
        fs.remove(owner, { force: true }).pipe(Effect.orDie),
      );
      const relay = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            GitRelay.listen(
              Number.isInteger(previous) && previous > 0 && previous <= 65535
                ? previous
                : undefined,
            ),
          catch: failure,
        }),
        (relay) => Effect.promise(() => relay.close()),
      );
      if (relay.port !== previous) yield* fs.writeFileString(port, String(relay.port));
      return relay;
    }),
  );
});

const startNamespace = Effect.fn(function* (namespace: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(namespace)) {
    return yield* failure(`Invalid namespace "${namespace}"`);
  }
  const storage = yield* Storage.Storage;
  const directory = "disk" in storage ? storage.disk?.path : undefined;
  if (!directory) return yield* failure("Artifacts requires disk-backed storage");
  const workerd = yield* Workerd.Workerd;
  const path = yield* Path.Path;
  const id = createHash("sha256").update(namespace).digest("hex").slice(0, 32);
  const root = yield* canonicalizeDirectory(path.join(directory, "artifacts", id));
  const relay = yield* claim(root, namespace);
  const metadata = yield* canonicalizeDirectory(path.join(root, "metadata"));
  const backend = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () =>
        (await import("./artifacts/GitServer.ts")).startGitSidecar(path.join(root, "git")),
      catch: failure,
    }),
    (server) => Effect.promise(() => server.close()),
  );
  const script = yield* Effect.tryPromise({
    try: () =>
      loadInternalWorker("#cloudflare-runtime-core-worker/bindings/artifacts/Artifacts.worker"),
    catch: failure,
  });
  const name = `artifacts-${id}`;
  const service = { name, entrypoint: "LocalArtifactsNamespace" };
  const className = "LocalArtifactsNamespaceObject";
  // The Git socket only handles authenticated HTTP. Give Worker RPC a
  // separate socket and a private CONNECT host per namespace.
  const http = { capnpConnectHost: randomUUID() };
  let stopped = false;
  const detach = () => {
    stopped = true;
    relay.setRuntimePort(undefined);
  };
  const ports = yield* workerd.serve(
    {
      sockets: [
        { name: "git", address: "127.0.0.1:0", http: {}, service },
        { name: "rpc", address: "127.0.0.1:0", http, service },
      ],
      services: [
        { name: "metadata", disk: { path: metadata, writable: true } },
        {
          name: "backend",
          external: {
            address: backend.address,
            http: {
              injectRequestHeaders: [{ name: "X-Local-Artifacts-Backend", value: backend.secret }],
            },
          },
        },
        {
          name,
          worker: {
            compatibilityDate: DEFAULT_COMPATIBILITY_DATE,
            modules: formatInternalWorkerModules(script),
            bindings: [
              {
                name: "config",
                json: JSON.stringify({ namespace, origin: `http://127.0.0.1:${relay.port}` }),
              },
              { name: "localArtifactsNamespace", durableObjectNamespace: { className } },
              { name: "gitBackend", service: { name: "backend" } },
            ],
            durableObjectNamespaces: [{ className, uniqueKey: id, enableSql: true }],
            durableObjectStorage: { localDisk: "metadata" },
          },
        },
      ],
    },
    {},
    { onExit: detach },
  );
  if (!ports.rpc || !ports.git) return yield* failure("Missing bound Artifacts ports");
  // Stop forwarding Git credentials before workerd releases its port.
  yield* Effect.addFinalizer(() => Effect.sync(detach));
  if (stopped) return yield* failure("Artifacts exited during startup");
  relay.setRuntimePort(ports.git);
  return {
    service: { name, external: { address: `127.0.0.1:${ports.rpc}`, http } },
    stopped: () => stopped,
  };
});

export const ArtifactsLive = Layer.effect(
  Artifacts,
  Effect.gen(function* () {
    // Workers run in separate processes. A single host owns a namespace's
    // SQLite files and Git listener, even while one Worker replaces another.
    const hosts = yield* ScopedCache.makeWith({
      capacity: Infinity,
      timeToLive: (exit) => (Exit.isFailure(exit) ? 0 : Infinity),
      lookup: (namespace: string) =>
        Effect.gen(function* () {
          const scope = yield* Scope.fork(yield* Effect.scope);
          return yield* startNamespace(namespace).pipe(
            Scope.provide(scope),
            Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
            Effect.mapError((cause) => (cause._tag === "ConfigError" ? cause : failure(cause))),
          );
        }),
    });

    // Invalidation removes the cache entry before its scope finishes closing.
    // Serialize rebinds so a replacement cannot race its predecessor's listener.
    const rebind = yield* Semaphore.make(1);
    const getHost = (namespace: string) =>
      rebind.withPermits(1)(
        Effect.gen(function* () {
          yield* ScopedCache.invalidateWhen(hosts, namespace, (host) => host.stopped());
          return (yield* ScopedCache.get(hosts, namespace)).service;
        }),
      );

    return Artifacts.of(
      Effect.sync(() => {
        const services: Config.Service[] = [];
        return {
          defer: Effect.gen(function* () {
            if (!services.length) return {};
            const esModule = yield* formatExtensionModule({
              worker: () =>
                loadInternalWorker(
                  "#cloudflare-runtime-core-worker/bindings/artifacts/ArtifactsBinding.worker",
                ),
            });
            return {
              services,
              extensions: [{ modules: [{ name: moduleName, internal: true, esModule }] }],
            };
          }),
          api: {
            bind: (binding, namespace) =>
              Effect.gen(function* () {
                const host = yield* getHost(namespace);
                if (!services.includes(host)) services.push(host);
                return {
                  name: binding,
                  wrapped: {
                    moduleName,
                    innerBindings: [{ name: "namespace", service: { name: host.name } }],
                  },
                };
              }),
          },
        };
      }),
    );
  }),
);
