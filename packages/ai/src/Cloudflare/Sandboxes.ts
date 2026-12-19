/**
 * `AI.Sandboxes` on Cloudflare Containers.
 *
 * @module
 */
import type { Container } from "@alchemy.run/cloudflare/Containers/Container";
import type {
  ContainerClient,
  ContainerProcess,
} from "@alchemy.run/cloudflare/Containers/ContainerClient";
import type {
  ContainerWorkspaceOptions,
  PersistentContainer,
  PersistentContainerStartOptions,
} from "@alchemy.run/cloudflare/Containers/ContainerPersistence";
import type { Providers } from "@alchemy.run/cloudflare/Providers";
import { DurableObjectCallbacks } from "@alchemy.run/cloudflare/Workers/AlarmCallback";
import {
  declareHostClass,
  type DurableObjectHostImpl,
} from "@alchemy.run/cloudflare/Workers/ObjectHost";
import { sandboxGatewayRoute } from "@alchemy.run/cloudflare/Workers/SandboxGateway";
import type { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as SandboxApi from "alchemy/Sandbox";
import { base64ToBytes } from "alchemy/Util/base64";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { Base64 } from "effect/encoding";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService, type SandboxHandle } from "../Sandbox.ts";
import { type Workspaces } from "../Workspaces.ts";

const USE = { platform: "AICloudflare.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * The size of each sandbox's container.
   * @default "lite"
   */
  readonly instance?: PersistentContainerStartOptions["instance"];
  /**
   * Whether a sandbox reaches the internet. A sandbox without it reaches
   * only the gateway of its Worker (`Cloudflare.Workers.SandboxGateway`),
   * over HTTPS; with no gateway it reaches nothing. Any other request it
   * makes hangs.
   * @default true
   */
  readonly enableInternet?: boolean;
  /**
   * Environment variables of the container's main process. A command gets
   * its own through `exec`'s `env`.
   * @default {}
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * How long a sandbox keeps running after its last command.
   * @default "10 minutes"
   */
  readonly idleTimeout?: Duration.Input;
  /**
   * How a sandbox's files outlive its container. By default the whole
   * filesystem is saved once no command has run for `after` (10 seconds),
   * and restored when the sandbox next opens. `false` saves nothing: a
   * stopped sandbox opens empty, apart from its `workspace`.
   * @default {}
   */
  readonly snapshot?: false | { readonly after?: Duration.Input };
  /**
   * A directory kept in the sandbox's Durable Object storage as well, as a
   * path or with the directory names to leave out. What a command changed
   * is copied there as it ends, which lists the directory once per command:
   * about 0.1 s for 1,000 files and 2 s for 10,000 on a `lite` instance
   * (0.4 s on `standard-1`). `sync: "idle"` copies only when the sandbox is
   * idle. Its files are read and written without starting the container
   * while it is stopped.
   * @default undefined (no workspace)
   */
  readonly workspace?: string | ContainerWorkspaceOptions;
}

/** A command's options, as they cross to the sandbox's Durable Object. */
interface WireOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  /** Milliseconds. */
  readonly timeout?: number;
}

/** One piece of a started command's output, as it crosses back. */
interface WireOutput {
  readonly fd: "stdout" | "stderr";
  /** Base64. */
  readonly data: string;
  /** On the first piece only, which has no data: what `kill` names the command by. */
  readonly id?: number;
}

/** What a sandbox's Durable Object answers. */
interface SandboxObject {
  exec(
    command: SandboxApi.Command,
    options?: WireOptions,
  ): Effect.Effect<SandboxApi.ExecResult, unknown, RuntimeContext>;
  start(
    command: SandboxApi.Command,
    options?: WireOptions,
  ): Stream.Stream<WireOutput, unknown, RuntimeContext>;
  kill(id: number): Effect.Effect<void, unknown, RuntimeContext>;
  read(path: string): Effect.Effect<Uint8Array, unknown, RuntimeContext>;
  write(path: string, data: Uint8Array): Effect.Effect<void, unknown, RuntimeContext>;
  suspend(): Effect.Effect<void, unknown, RuntimeContext>;
  remove(): Effect.Effect<void, unknown, RuntimeContext>;
}

const decoder = new TextDecoder();

/** Where Cloudflare puts the CA that signs what an HTTPS intercept answers with. */
const INTERCEPT_CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";

/**
 * What makes a command trust that CA, whatever the image has installed:
 * OpenSSL and curl, git, Node and Python each read their own variable. Set
 * only for a sandbox with no internet, where an intercept answers every
 * request that is answered at all.
 */
const TRUST_INTERCEPT_CA = {
  SSL_CERT_FILE: INTERCEPT_CA,
  CURL_CA_BUNDLE: INTERCEPT_CA,
  GIT_SSL_CAINFO: INTERCEPT_CA,
  NODE_EXTRA_CA_CERTS: INTERCEPT_CA,
  REQUESTS_CA_BUNDLE: INTERCEPT_CA,
};

/** A shell line runs with the image's shell; an argument vector runs as it is. */
const argv = (command: SandboxApi.Command): string[] =>
  typeof command === "string" ? ["sh", "-c", command] : [...command];

const wire = (options: SandboxApi.ExecOptions | undefined): WireOptions => ({
  ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
  ...(options?.env === undefined ? {} : { env: { ...options.env } }),
  ...(options?.timeout === undefined
    ? {}
    : { timeout: Duration.toMillis(Duration.fromInputUnsafe(options.timeout)) }),
});

/** What a sandbox's Durable Object runs: one container, saved once it is idle. */
const sandboxObject = (
  base: Container.Decl.Any,
  options: SandboxesOptions,
): Effect.Effect<Effect.Effect<SandboxObject, never, any>, never, any> =>
  Effect.gen(function* () {
    // Binds the container to this class. It starts with the first command.
    const container: ContainerClient = yield* base;
    /** Whether anything outlives the container. */
    const kept = options.snapshot !== false || options.workspace !== undefined;

    return Effect.gen(function* () {
      // A sandbox with no internet still reaches its Worker's gateway: requests
      // to the gateway's host leave through the Worker's binding to it.
      const gateway = options.enableInternet === false ? yield* sandboxGatewayRoute : undefined;
      const trust = gateway === undefined ? {} : TRUST_INTERCEPT_CA;
      const sandbox: PersistentContainer = yield* container.snapshots({
        start: {
          instance: options.instance ?? "lite",
          enableInternet: options.enableInternet ?? true,
          ...(options.env === undefined && gateway === undefined
            ? {}
            : { env: { ...trust, ...options.env } }),
        },
        ...(gateway === undefined
          ? {}
          : { beforeStart: container.interceptOutboundHttps(gateway.host, gateway.fetcher) }),
        ...(options.idleTimeout === undefined ? {} : { idleTimeout: options.idleTimeout }),
        ...(options.snapshot === false
          ? { snapshot: false }
          : options.snapshot?.after === undefined
            ? {}
            : { after: options.snapshot.after }),
        ...(options.workspace === undefined
          ? {}
          : {
              workspace:
                typeof options.workspace === "string"
                  ? { directory: options.workspace }
                  : options.workspace,
            }),
      });
      /** The commands `start` left running, by the id this instance gave them. */
      const started = new Map<number, Pick<ContainerProcess, "kill">>();
      let next = 0;

      const run = (command: SandboxApi.Command, options: WireOptions | undefined) =>
        sandbox.exec(argv(command), {
          ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options?.env === undefined && gateway === undefined
            ? {}
            : { env: { ...trust, ...options?.env } }),
        });

      return {
        exec: (command, options) =>
          Effect.gen(function* () {
            const process = yield* run(command, options);
            const output = yield* process
              .output()
              .pipe(
                options?.timeout === undefined
                  ? Effect.asSome
                  : Effect.timeoutOption(options.timeout),
              );
            // A command past its timeout is killed as its scope closes, and reported as `timeout(1)` does.
            if (Option.isNone(output)) return { exitCode: 124, stdout: "", stderr: "timed out" };
            return {
              exitCode: output.value.exitCode,
              stdout: decoder.decode(output.value.stdout),
              stderr: decoder.decode(output.value.stderr),
            };
          }).pipe(Effect.scoped),
        start: (command, options) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const process = yield* run(command, options);
              const id = ++next;
              started.set(id, process);
              yield* Effect.addFinalizer(() => Effect.sync(() => void started.delete(id)));
              const piece = (fd: WireOutput["fd"]) => (data: Uint8Array) => ({
                fd,
                data: Base64.encode(data),
              });
              // The first piece crosses at once, so the caller isn't held until the command prints.
              return Stream.concat(
                Stream.make<[WireOutput]>({ fd: "stdout", data: "", id }),
                Stream.merge(
                  Stream.map(process.stdout ?? Stream.empty, piece("stdout")),
                  Stream.map(process.stderr ?? Stream.empty, piece("stderr")),
                ),
              );
            }),
          ),
        kill: (id) => Effect.suspend(() => started.get(id)?.kill(9) ?? Effect.void),
        read: (path) => sandbox.files.read(path),
        write: (path, data) => sandbox.files.write(path, data),
        // A sandbox that keeps nothing would lose its files: it sleeps when idle instead.
        suspend: () => (kept ? sandbox.suspend : Effect.void),
        remove: () => sandbox.reset,
      } satisfies SandboxObject;
    }).pipe(Effect.provide(DurableObjectCallbacks), Effect.orDie);
  });

/** The sandbox a harness uses: each call goes to the sandbox's Durable Object. */
const handleOf = (object: SandboxObject): SandboxHandle => ({
  exec: (command, options) => object.exec(command, wire(options)),
  start: (command, options) =>
    Effect.sync(() => {
      /** Known once the command's first piece arrives. */
      let id: number | undefined;
      return {
        output: object.start(command, wire(options)).pipe(
          Stream.filter((piece) => {
            if (piece.id !== undefined) id = piece.id;
            return piece.data !== "";
          }),
          Stream.map((piece) => ({ fd: piece.fd, data: base64ToBytes(piece.data) })),
        ),
        // Ending the output kills a command that has not said its id yet.
        kill: () => Effect.suspend(() => (id === undefined ? Effect.void : object.kill(id))),
      };
    }),
  files: {
    read: (path) => object.read(path),
    write: (path, data) =>
      object.write(path, typeof data === "string" ? new TextEncoder().encode(data) : data),
  },
});

/**
 * Run a harness's sandboxes on Cloudflare Containers, each started from
 * `base`: a `Cloudflare.Container` with `schedulingPolicy: "durable_object"`.
 * Any image works. Commands run through the container's own `exec`, so
 * nothing is installed in it.
 *
 * Each sandbox is a Durable Object of a class this declares on the Worker
 * that provides the Layer, named after the key, with one container. The
 * container's files are saved once no command has run for 10 seconds and
 * restored when the sandbox next opens, so they outlive the container.
 * `suspend` saves and stops it, and `remove` stops it and forgets what was
 * saved.
 *
 * Provide the Layer to the Worker, which is where the class is declared.
 * `AICloudflare.ProcessSessions` does that for the Layer it is given. A
 * Durable Object of your own that provides it to its harness needs it on
 * the Worker as well.
 *
 * There is no key to hold: the container is a binding of the Worker.
 *
 * ### Sandboxes from an image
 * **Example:** A sandbox for each conversation
 * ```typescript
 * // src/Sandbox.ts
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 *
 * export class Base extends Cloudflare.Container<Base>()("Base", {
 *   schedulingPolicy: "durable_object",
 *   image: "node:22-bookworm",
 * }) {}
 *
 * export const SandboxLive = AICloudflare.Sandboxes(Base);
 * ```
 *
 * **Example:** A Durable Object of your own, and its Worker
 * ```typescript
 * export class Agent extends Cloudflare.DurableObject<Agent>()(
 *   "Agent",
 *   Effect.gen(function* () {
 *     const harness = yield* Pi.Harness({ models: [Smart], tools: [AI.CodingTools] });
 *     return Effect.succeed({ create: (name: string) => harness.createConversation({ name }) });
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         SmartLive,
 *         PiCloudflare.DurableObjectStorage,
 *         Pi.CodingTools.pipe(Layer.provideMerge(SandboxLive)),
 *       ),
 *     ),
 *   ),
 * ) {}
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const agents = yield* Agent;
 *     return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
 *   }).pipe(Effect.provide(SandboxLive)),
 * ) {}
 * ```
 *
 * **Example:** A process whose sessions each get a sandbox
 * ```typescript
 * const Harness = Layer.mergeAll(Pi.HarnessLive, Pi.CodingTools, AI.DefaultModel(Smart)).pipe(
 *   Layer.provide(Layer.mergeAll(PiCloudflare.DurableObjectStorage, SmartLive, SandboxLive)),
 * );
 *
 * export const EngineerSessions = AICloudflare.ProcessSessions(
 *   EngineerLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * ### Size and network
 * A sandbox reaches the internet unless you turn it off. Without it a
 * request the sandbox makes hangs, so anything a tool needs has to be in
 * the image.
 *
 * **Example:** A larger sandbox with no network
 * ```typescript
 * export const SandboxLive = AICloudflare.Sandboxes(Base, {
 *   instance: "standard-1",
 *   enableInternet: false,
 *   idleTimeout: "30 minutes",
 * });
 * ```
 *
 * With `Cloudflare.Workers.SandboxGateway` beneath it, a sandbox with no
 * network still reaches that gateway, and so the bindings a process was
 * granted. Each command trusts the certificate Cloudflare answers with, so
 * the image needs nothing installed.
 *
 * **Example:** A sandbox that reaches its gateway and nothing else
 * ```typescript
 * export const SandboxLive = Layer.mergeAll(
 *   AICloudflare.Sandboxes(Base, { enableInternet: false }),
 *   GitHub.PushRepositoryHttp,
 * ).pipe(
 *   Layer.provide(
 *     Gateway.only(GitHub.PushRepository).pipe(Layer.provide(Cloudflare.Workers.SandboxGateway)),
 *   ),
 * );
 * ```
 *
 * ### Keeping files
 * A snapshot of the whole filesystem restores only onto the image it was
 * taken on, and expires 30 days after it was last restored. A `workspace`
 * is kept in the sandbox's Durable Object storage, for good: it outlives a
 * change of image, and is read and written without starting the container
 * while it is stopped.
 *
 * **Example:** Keep the source in storage and the rest in the snapshot
 * ```typescript
 * export const SandboxLive = AICloudflare.Sandboxes(Base, {
 *   workspace: { directory: "/workspace", exclude: ["node_modules", ".venv"] },
 * });
 * ```
 *
 * **Example:** Keep nothing
 * ```typescript
 * export const SandboxLive = AICloudflare.Sandboxes(Base, { snapshot: false });
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/cloudflare
 */
export const Sandboxes = <Req = never>(
  base: Container.Decl<any, any, string, Req, any>,
  options: SandboxesOptions = {},
): Layer.Layer<SandboxesService, never, Worker | Providers | Workspaces | Req> =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const namespace = yield* declareHostClass(
        `${base["~alchemy/Id"]}Sandbox`,
        {},
        sandboxObject(base, options) as unknown as DurableObjectHostImpl,
      );
      // A container has no host to mount on: its workspaces say where it works.
      const workspaces = yield* mountWorkspaces();
      const object = (key: string) => namespace.getByName(key) as unknown as SandboxObject;
      return {
        open: (key) => openWorkspace(workspaces, key, handleOf(object(key)), USE),
        suspend: (key) => object(key).suspend(),
        remove: (key) =>
          removeWorkspace(
            workspaces,
            key,
            Effect.sync(() => handleOf(object(key))),
          ).pipe(Effect.andThen(object(key).remove())),
      };
    }),
  ) as Layer.Layer<SandboxesService, never, Worker | Providers | Workspaces | Req>;
