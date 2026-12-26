import { dotAlchemyDirectory } from "alchemy/AlchemyContext";
import * as Bundle from "alchemy/Bundle/Bundle";
import { isResolved, stripEffects } from "alchemy/Diff";
import type { Prepare } from "alchemy/Local/RpcProvider";
import { Stack } from "alchemy/Stack";
import { LogAnnotation } from "alchemy/Util/LogAnnotation";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { getCompatibility } from "./Compatibility.ts";
import type { ModuleRule } from "./Sources/Prebuilt.ts";
import { isPythonMain } from "./Sources/Python.ts";
import {
  makeEffectVirtualEntry,
  WorkerBundle,
  type WorkerBundleOptions,
  workerBundleOptions,
} from "./Sources/Rolldown.ts";
import type { Worker, WorkerProps } from "./Worker.ts";

/** Plain data: what `stripEffects` and the sidecar's serialization keep. */
const isPlainContainer = (value: object) => {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype || proto === null;
};

/**
 * Whether `value` holds something that cannot reach a local provider as
 * data: a function (a rolldown plugin hook, an `external` predicate) or any
 * object that isn't plain data (a `RegExp` hook filter, a plugin passed as a
 * Promise, a class-instance plugin with hooks on its prototype).
 * `stripEffects` drops all of them, and the sidecar's RPC serialization
 * turns them into `null` / `{}`.
 */
const hasRuntimeValues = (value: unknown, seen = new WeakSet<object>()): boolean => {
  if (typeof value === "function") return true;
  if (value === null || typeof value !== "object" || seen.has(value)) return false;
  if (!isPlainContainer(value)) return true;
  seen.add(value);
  return Object.values(value).some((child) => hasRuntimeValues(child, seen));
};

/**
 * A Worker whose `build` the local provider cannot receive intact: bundled
 * with rolldown from `main` (not `script`, `vite`, `source`, Python or a
 * prebuilt `bundle: false`) and served locally (not `dev.mode: "external"`),
 * with functions or RegExps in `build`.
 */
const needsPrebuild = (props: WorkerProps) =>
  props.bundle !== false &&
  props.source === undefined &&
  props.script === undefined &&
  !props.vite &&
  typeof props.main === "string" &&
  !isPythonMain(props.main) &&
  props.dev?.mode !== "external" &&
  hasRuntimeValues(props.build);

/**
 * What decides the bundle's contents. Functions and other non-plain values
 * count by identity: a plugin's source says nothing about the values its closure
 * captured (`answerPlugin(42)` and `answerPlugin(43)` read the same), so
 * only the same objects can reuse a running watcher. Plain containers count
 * by value, since prop resolution may copy them. Effects (a Durable Object's
 * constructor in `exports`) only contribute their position.
 */
const identities = new WeakMap<object, number>();
let nextIdentity = 0;
const identityOf = (value: object) => {
  let id = identities.get(value);
  if (id === undefined) identities.set(value, (id = ++nextIdentity));
  return id;
};

const fingerprint = (value: unknown, seen = new WeakSet<object>()): unknown => {
  if (typeof value === "function") return `fn:${identityOf(value)}`;
  if (value === null || typeof value !== "object") return value;
  if (Effect.isEffect(value)) return "[effect]";
  if (!isPlainContainer(value)) return `obj:${identityOf(value)}`;
  if (seen.has(value)) return "[cycle]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((child) => fingerprint(child, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, fingerprint(child, seen)]),
  );
};

/**
 * Every file of the bundle is a module. The bundler names each file so its
 * extension decides its module type (a `Text` rule over `notes.md` emits
 * `notes.md.txt`), and the prebuilt reader types files by extension too.
 */
const PREBUILT_RULES: ModuleRule[] = [{ globs: ["**/*"] }];

/**
 * A name as one path segment of its own: never nested (`/`), never `.`,
 * `..` or empty, so removing one Worker's directory can't reach another's.
 * An empty name becomes `%`, which encoding never produces otherwise.
 */
const segment = (name: string) => encodeURIComponent(name).replaceAll(".", "%2E") || "%";

/**
 * Where a Worker's prebuilt bundle lives: `out/` holds the served files and
 * `tmp/` files mid-write (outside `out/`, so the provider never reads one).
 */
const prebuiltPaths = (
  path: Path.Path,
  dotAlchemy: string,
  stack: { readonly name: string; readonly stage: string },
  fqn: string,
) => {
  const base = path.join(
    path.resolve(dotAlchemy),
    "local",
    "prebuilt",
    segment(stack.name),
    segment(stack.stage),
    segment(fqn),
  );
  return { base, out: path.join(base, "out"), tmp: path.join(base, "tmp") };
};

/**
 * Removes a deleted Worker's prebuilt bundle, so a Worker re-created under
 * the same name never falls back to it. Called by the local provider's
 * delete; a no-op for Workers that were never prebuilt.
 */
export const removePrebuilt = Effect.fn(function* (
  dotAlchemy: string,
  stack: { readonly name: string; readonly stage: string },
  fqn: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const { base } = prebuiltPaths(yield* Path.Path, dotAlchemy, stack, fqn);
  yield* fs.remove(base, { recursive: true, force: true }).pipe(Effect.ignore);
});

/**
 * The entry's name in every prebuilt bundle. The provider reads a prebuilt
 * Worker's modules from the entry's directory and keeps reading the `main` it
 * was given, so it has one fixed name at the output root.
 */
const ENTRY = "worker.js";

interface Prebuild {
  readonly key: string;
  /** The Worker instance it bundles for; a delete of another leaves it. */
  instanceId: string;
  /** Done once `out/` holds a bundle to serve. */
  readonly ready: Deferred.Deferred<void, Bundle.BundleError>;
  readonly fiber: Fiber.Fiber<void>;
}

/**
 * The local Worker provider's {@link Prepare} hooks: bundle a Worker
 * whose `build` holds plugins (or other functions and RegExps) in the
 * calling process, where those values still exist, and hand the provider
 * the output as a prebuilt (`bundle: false`) Worker.
 *
 * Props reach the local provider as plain data, so it would otherwise bundle
 * with every plugin reduced to its `name` (#3362). Here rolldown runs in
 * watch mode with the Worker's real options, as a deploy bundles it, and
 * writes each build to `.alchemy/local/prebuilt/<stack>/<stage>/<fqn>/out`.
 * The provider serves that directory and re-reads it when a rebuild changes
 * it, so source edits reach the running Worker without a replan.
 *
 * Watchers live in the provider layer's scope: under `alchemy dev` that is
 * one stack generation. A reload stops them and the next generation's plan
 * starts new ones; the files left on disk keep the Worker serving meanwhile.
 */
export const prepareLocalWorker: Effect.Effect<
  Prepare<Worker>,
  never,
  FileSystem.FileSystem | Path.Path | Stack | Scope.Scope
> = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const layerStack = yield* Stack;
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const dotAlchemy = yield* dotAlchemyDirectory;
  /** One watcher per stack, stage and Worker. */
  const prebuilds = new Map<string, Prebuild>();
  const lock = Semaphore.makeUnsafe(1);

  // One provider layer can serve several stacks.
  const slotOf = Effect.fn(function* (fqn: string) {
    const stack = Option.getOrElse(yield* Effect.serviceOption(Stack), () => layerStack);
    return { stack, slot: `${stack.name}\u0000${stack.stage}\u0000${fqn}` };
  });

  /** Writes through a temporary file, so the provider never reads half a module. */
  const writeAtomic = Effect.fn(function* (
    tmp: string,
    target: string,
    name: string,
    content: string | Uint8Array,
  ) {
    const temp = path.join(tmp, name);
    yield* fs.makeDirectory(tmp, { recursive: true });
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* typeof content === "string"
      ? fs.writeFileString(temp, content)
      : fs.writeFile(temp, content);
    yield* fs.rename(temp, target);
  });

  /** Mirrors a build into `out`. */
  const writeOutput = Effect.fn(function* (out: string, tmp: string, output: Bundle.BundleOutput) {
    // The entry last, so a re-read never sees it import a chunk not yet
    // written. Always rewritten: the provider watches only its directory,
    // so a nested chunk's change alone would go unseen.
    const [entry, ...modules] = output.files;
    for (const file of [...modules, entry]) {
      const content = file.content as string | Uint8Array;
      yield* writeAtomic(tmp, path.join(out, file.path), file.hash, content);
    }
    const emitted = new Set(output.files.map((file) => file.path));
    for (const file of yield* fs.readDirectory(out, { recursive: true })) {
      if (emitted.has(file.replaceAll("\\", "/"))) continue;
      const stale = path.join(out, file);
      const info = yield* fs.stat(stale).pipe(Effect.option);
      if (Option.isSome(info) && info.value.type === "File") {
        yield* fs.remove(stale).pipe(Effect.ignore);
      }
    }
  });

  const start = Effect.fn(function* (
    fqn: string,
    instanceId: string,
    options: WorkerBundleOptions,
    key: string,
    stack: { readonly name: string; readonly stage: string },
    slot: string,
  ) {
    const { out, tmp } = prebuiltPaths(path, dotAlchemy, stack, fqn);
    const entry = path.join(out, ENTRY);
    const ready = yield* Deferred.make<void, Bundle.BundleError>();
    const bundler = yield* WorkerBundle.pipe(Effect.provide(context));
    const onEvent = Effect.fn(function* (event: Bundle.BundleWatchEvent) {
      if (event._tag === "Success") {
        yield* writeOutput(out, tmp, event.output);
        yield* Deferred.succeed(ready, undefined);
        return;
      }
      if (event._tag !== "Error") return;
      yield* Effect.logError(`Worker bundle failed`, event.error);
      // A later broken rebuild, or a first one with an earlier run's bundle
      // on disk, keeps serving that bundle until the next good build.
      if (yield* Deferred.isDone(ready)) return;
      if (!(yield* fs.exists(entry))) {
        // Nothing to serve: answer every request with the error, as the
        // provider does for a Worker it bundles itself.
        const message = JSON.stringify(`Worker bundle failed: ${event.error.message}`);
        const placeholder = `export default { fetch: () => new Response(${message}, { status: 500 }) };\n`;
        yield* writeAtomic(tmp, entry, "placeholder", placeholder);
      }
      yield* Deferred.succeed(ready, undefined);
    });
    const fiber = yield* bundler.watch(options).pipe(
      Stream.runForEach((event) =>
        onEvent(event).pipe(
          Effect.mapError((cause) =>
            Bundle.BundleError.make({
              message: `Failed to write the Worker bundle to ${out}`,
              cause,
            }),
          ),
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Deferred.failCause(ready, cause as Cause.Cause<Bundle.BundleError>).pipe(
              Effect.andThen(Effect.logError(`Worker bundle watcher stopped`, cause)),
            ),
      ),
      // A stopped watcher is never reused, and leaves no caller waiting.
      Effect.ensuring(
        Effect.suspend(() => {
          if (prebuilds.get(slot)?.ready === ready) prebuilds.delete(slot);
          return Deferred.fail(
            ready,
            Bundle.BundleError.make({ message: `Worker bundle watcher for ${fqn} stopped` }),
          );
        }),
      ),
      Effect.annotateLogs(LogAnnotation.fqn, fqn),
      Effect.provide(context),
      Effect.forkIn(scope),
    );
    return { key, instanceId, ready, fiber } satisfies Prebuild;
  });

  /** Stops a deleted Worker's watcher, so it never writes for it again. */
  const release: Prepare<Worker>["release"] = ({ fqn, instanceId }) =>
    Effect.flatMap(slotOf(fqn), ({ slot }) =>
      Semaphore.withPermits(
        lock,
        1,
      )(
        Effect.suspend(() => {
          const prebuild = prebuilds.get(slot);
          // A create-first replacement's old generation must not stop its
          // successor's watcher.
          if (prebuild?.instanceId !== instanceId) return Effect.void;
          prebuilds.delete(slot);
          return Fiber.interrupt(prebuild.fiber);
        }),
      ),
    );

  const props: Prepare<Worker>["props"] = ({ id, fqn, instanceId, news }) =>
    Effect.gen(function* () {
      const props = news as WorkerProps;
      // Plan time can see unresolved props; the provider skips its diff for
      // those, and reconcile prepares again once they resolve.
      if (!isResolved(stripEffects(props))) return news;
      if (!needsPrebuild(props)) {
        // A Worker that no longer needs prebuilding stops its old watcher.
        yield* release({ id, fqn, instanceId });
        return news;
      }
      const { stack, slot } = yield* slotOf(fqn);
      const options = workerBundleOptions({
        id,
        props: {
          ...props,
          build: {
            ...props.build,
            // `file` would take precedence over `entryFileNames`.
            output: { ...props.build?.output, file: undefined, entryFileNames: ENTRY },
          },
        },
        compatibility: getCompatibility(props),
        stack: { name: stack.name, stage: stack.stage },
      });
      // The options the watcher bundles with, so any change to them starts
      // a new one. An Effect Worker's `exports` hold functions made anew on
      // every plan, and reach the bundle only as the entry code they
      // generate, so that code stands in for them.
      const key = JSON.stringify(
        fingerprint({
          ...options,
          entry:
            options.entry.kind === "effect"
              ? makeEffectVirtualEntry(options.entry.exports, options.stack, {
                  prewarm: options.entry.prewarm,
                })("")
              : options.entry,
        }),
      );
      // Uninterruptible: a watcher forked but never registered would keep
      // writing the directory unowned.
      const prebuild = yield* Semaphore.withPermits(
        lock,
        1,
      )(
        Effect.gen(function* () {
          const existing = prebuilds.get(slot);
          if (existing?.key === key) {
            existing.instanceId = instanceId;
            return existing;
          }
          const prebuild = yield* start(fqn, instanceId, options, key, stack, slot);
          prebuilds.set(slot, prebuild);
          // Only once its successor is registered, so a plan waiting on it
          // follows the successor instead.
          if (existing) yield* Fiber.interrupt(existing.fiber);
          return prebuild;
        }).pipe(Effect.uninterruptible),
      );
      // Both write the same directory, so a plan whose watcher an
      // overlapping plan replaced serves the replacement's bundle.
      const served = (prebuild: Prebuild): Effect.Effect<void, Bundle.BundleError> =>
        Deferred.await(prebuild.ready).pipe(
          Effect.catch((error) => {
            const next = prebuilds.get(slot);
            return next !== undefined && next !== prebuild ? served(next) : Effect.fail(error);
          }),
        );
      yield* served(prebuild);
      const { build: _build, ...rest } = props;
      return {
        ...rest,
        main: path.join(prebuiltPaths(path, dotAlchemy, stack, fqn).out, ENTRY),
        rules: PREBUILT_RULES,
        bundle: false,
        // The flags the bundle was built for: a prebuilt Worker would
        // otherwise lose the defaults only bundled Workers get
        // (`nodejs_compat`, `new_module_registry`), which its imports need.
        compatibility: getCompatibility(props),
      } as Worker["Props"];
    });

  return { props, release };
});
