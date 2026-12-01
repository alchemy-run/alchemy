import type { Credentials } from "@distilled.cloud/yandex-cloud/Credentials";
import * as iam from "@distilled.cloud/yandex-cloud/iam_service_account";
import * as functions from "@distilled.cloud/yandex-cloud/serverless_functions_function";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Bundle from "alchemy/Bundle/Bundle";
import * as TempRoot from "alchemy/Bundle/TempRoot";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { Resource, ResourceBinding } from "alchemy/Resource";
import { envString } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { toWireSeconds } from "alchemy/Util/Duration";
import { moduleExtension } from "alchemy/Util/Node";
import { sha256, sha256Object } from "alchemy/Util/sha256";
import { zipFiles } from "alchemy/Util/zip";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import {
  type AccessGrant,
  normalizeGrants,
  syncGrants,
  updateResourceGrants,
} from "../AccessBindings.ts";
import { YandexCloudEnvironment } from "../Environment.ts";
import {
  desiredLabels,
  diffLabels,
  hasAlchemyLabels,
  isAlchemyOwned,
  labelRecord,
  stripInternalLabels,
} from "../Labels.ts";
import { waitOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";
import { type HostBinding, serviceAccountHostBundle } from "../YandexBindings.ts";
import {
  makeFunctionRuntimeContext,
  type FunctionRuntimeContext,
} from "./FunctionRuntimeContext.ts";
import {
  deleteSecretEnv,
  secretEnvName,
  splitSecretEnv,
  syncSecretEnv,
  type SecretEnvMode,
} from "./SecretEnv.ts";

/** The Node.js runtime a bundled `main` runs on. */
export const DEFAULT_RUNTIME = "nodejs22";

/** Inline version content is limited to 3.5 MB. */
const MAX_INLINE_CONTENT_BYTES = 3_500_000;

/** Makes Node.js load the bundled `index.js` as an ES module. */
const PACKAGE_JSON = `${JSON.stringify({ private: true, type: "module", main: "index.js" })}\n`;

/** The role that lets anyone call a public function. */
const FUNCTION_INVOKER = "functions.functionInvoker";

export interface FunctionProps extends PlatformProps {
  /**
   * The program. With an Effect implementation (`main: import.meta.url`)
   * the class's `fetch` serves requests; with `isExternal: true` the
   * module's `fetch(request, env)` does.
   */
  main?: string;
  /** Named export to load from `main`. @default "default" */
  handler?: string;
  /**
   * Name of the function, unique in the folder: 3-63 lowercase letters,
   * digits and hyphens. If omitted, a unique name is generated. A rename
   * updates the function in place.
   */
  name?: string;
  /** Description of the function. */
  description?: string;
  /** User-defined labels. Alchemy's ownership labels are merged in. */
  labels?: Record<string, string>;
  /** Runtime of the function's versions. @default "nodejs22" */
  runtime?: string;
  /** Memory, in MB (128 to 8192). @default 128 */
  memory?: number;
  /**
   * Longest a call may run, e.g. `"30 seconds"` (up to 1 hour).
   * @default "10 seconds"
   */
  timeout?: Duration.Input;
  /** Calls one instance serves at a time (1 to 16). @default 1 */
  concurrency?: number;
  /**
   * Let anyone call the function over HTTPS without an IAM token: assigns
   * `functions.functionInvoker` to `allUsers` on this function.
   * @default false
   */
  public?: boolean;
  /**
   * The service account the function runs as. If omitted, Alchemy creates
   * one for the function; capabilities bound to the function grant their
   * roles to it.
   */
  serviceAccountId?: string;
  /**
   * Environment variables. Bindings add their own.
   */
  env?: Record<string, any>;
  /**
   * Where `Redacted` env values (yours, or a binding's) go:
   *
   * - `"lockbox"`: a Lockbox secret of the function's own, which the
   *   version reads into its environment. The version's configuration only
   *   names it, so viewers of the function don't see the values. Lockbox is
   *   not in the free tier; a function without `Redacted` values creates no
   *   secret.
   * - `"env"`: the version's own environment, like plain values. Free, but
   *   anyone with `functions.viewer` reads them with `getVersion`.
   * @default "lockbox"
   */
  secretEnv?: SecretEnvMode;
  /** Bundler options for `main`. */
  build?: Bundle.BundleConfig;
}

export interface Function extends Resource<
  "YandexCloud.Functions.Function",
  FunctionProps,
  {
    /** The function's id. */
    functionId: string;
    /** The function's name. */
    functionName: string;
    /** The folder the function belongs to. */
    folderId: string;
    /** The function's HTTPS URL, `https://functions.yandexcloud.net/<id>`. */
    url: string;
    /** The id of the version that serves calls. */
    versionId: string;
    /** The service account the function runs as. */
    serviceAccountId: string;
    /** Whether Alchemy created the service account for this function. */
    managedServiceAccount: boolean;
    /** Whether anyone may call the function without an IAM token. */
    public: boolean;
    /** The roles bindings granted the service account, as last applied. */
    accessBindings: AccessGrant[];
    /** Hash of the deployed version's code and settings. */
    versionHash: string;
    /** User-defined labels (Alchemy's ownership labels stripped). */
    labels: Record<string, string>;
  },
  HostBinding,
  Providers
> {}

export type FunctionServices = Credentials | HttpClient;
export type FunctionShape = Main<FunctionServices>;

/**
 * A Yandex Cloud Function running your program: an HTTPS endpoint billed
 * per call, which runs as its own service account.
 *
 * Capabilities bound to the function (named after Yandex Cloud IAM roles,
 * like `YandexCloud.Storage.BucketUploader`) assign their role on their one
 * resource to that service account, and run with the IAM token Cloud
 * Functions passes each call.
 *
 * ### Writing a Function
 * **Example:** An Effect handler
 * ```typescript
 * export default class Hello extends YandexCloud.Functions.Function<Hello>()(
 *   "Hello",
 *   { main: import.meta.url, public: true },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         return HttpServerResponse.text(`hello from ${request.url}`);
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** An async handler
 * ```typescript
 * // src/hello.ts
 * import type { HelloEnv } from "../alchemy.run.ts";
 *
 * export default {
 *   async fetch(request: Request, env: HelloEnv) {
 *     return new Response(`hello, ${env.GREETING}`);
 *   },
 * };
 *
 * // alchemy.run.ts
 * export const Hello = YandexCloud.Functions.Function("Hello", {
 *   main: "./src/hello.ts",
 *   isExternal: true,
 *   public: true,
 *   env: { GREETING: "world" },
 * });
 * export type HelloEnv = YandexCloud.InferEnv<typeof Hello>;
 * ```
 *
 * ### Using Capabilities
 * **Example:** Upload to a bucket
 * ```typescript
 * export default class Api extends YandexCloud.Functions.Function<Api>()(
 *   "Api",
 *   { main: import.meta.url, public: true },
 *   Effect.gen(function* () {
 *     const bucket = yield* YandexCloud.Storage.BucketUploader(Uploads);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* bucket.putObject({ Key: "hello.txt", Body: "hello" });
 *         return HttpServerResponse.text("stored");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(YandexCloud.Storage.BucketUploaderHttp)),
 * ) {}
 * ```
 *
 * ### Secrets
 * **Example:** Keep `Redacted` values in the function's environment
 * ```typescript
 * const api = yield* YandexCloud.Functions.Function("Api", {
 *   main: "./src/api.ts",
 *   isExternal: true,
 *   env: { STRIPE_KEY: Redacted.make("sk_live_…") },
 *   // Free, but visible to anyone with functions.viewer. The default,
 *   // "lockbox", keeps them in a Lockbox secret.
 *   secretEnv: "env",
 * });
 * ```
 *
 * @see https://yandex.cloud/docs/functions/
 *
 * @resource
 */
export const Function: Platform<Function, FunctionServices, FunctionShape, FunctionRuntimeContext> =
  Platform("YandexCloud.Functions.Function", {
    createRuntimeContext: makeFunctionRuntimeContext,
  });

export class FunctionBundleFailed extends Data.TaggedError(
  "YandexCloud.Functions.FunctionBundleFailed",
)<{ readonly message: string }> {}

/** The function or its service account did not show up after it was created. */
export class FunctionNotResolved extends Data.TaggedError(
  "YandexCloud.Functions.FunctionNotResolved",
)<{ readonly resourceName: string }> {}

/**
 * Bundles `main` with the bridge into one ES module `index.js`, shipped
 * with a `package.json` that makes Node.js load it as ESM (an Effect
 * program's dependencies may use top-level await).
 */
const bundleFunction = Effect.fn(function* (props: FunctionProps) {
  if (props.main === undefined) {
    return yield* new FunctionBundleFailed({
      message: "YandexCloud.Functions.Function needs main",
    });
  }
  const realMain = yield* TempRoot.resolveMainPath(props.main);
  const virtual = yield* Bundle.virtualEntryPlugin;
  const bridge = yield* Effect.sync(() =>
    import.meta.resolve(`./FunctionBridge${moduleExtension(import.meta.url)}`),
  );
  const handler = props.handler ?? "default";
  const output = yield* Bundle.build(
    serviceAccountHostBundle({
      ...props.build?.input,
      input: realMain,
      cwd: yield* TempRoot.findCwdForBundle(realMain),
      platform: "node",
      resolve: {
        ...props.build?.input?.resolve,
        conditionNames: [...Bundle.NODE_CONDITION_NAMES],
      },
      plugins: [
        props.build?.input?.plugins,
        virtual((entry) =>
          props.isExternal
            ? `import { makeAsyncHandler } from ${JSON.stringify(bridge)};\nimport * as mod from ${JSON.stringify(entry)};\nexport const handler = makeAsyncHandler(mod[${JSON.stringify(handler)}] ?? mod);`
            : `globalThis.__ALCHEMY_RUNTIME__ = true;\nimport { makeEffectHandler } from ${JSON.stringify(bridge)};\nimport { ${handler} as entrypoint } from ${JSON.stringify(entry)};\nexport const handler = makeEffectHandler(entrypoint);`,
        ),
      ],
    }),
    {
      ...props.build?.output,
      format: "esm",
      entryFileNames: "index.js",
      codeSplitting: false,
      minify: props.build?.output?.minify ?? true,
    },
    props.build,
  );
  const file = output.files.find((f) => f.path === "index.js");
  if (file === undefined) {
    return yield* new FunctionBundleFailed({ message: "the bundle produced no index.js" });
  }
  const code =
    typeof file.content === "string" ? file.content : new TextDecoder().decode(file.content);
  return { code, hash: yield* sha256(code) };
});

const activeBindings = (bindings: ReadonlyArray<ResourceBinding<HostBinding>>) =>
  bindings.filter(
    (binding: ResourceBinding<HostBinding> & { action?: string }) => binding.action !== "delete",
  );

const toName = (id: string, name: string | undefined) =>
  name ? Effect.succeed(name) : createPhysicalName({ id, maxLength: 63, lowercase: true });

const getFunction = (functionId: string) =>
  functions.getFunction({ functionId }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findByName = (folderId: string, name: string) =>
  functions.listFunctions.items({ folderId, filter: `name="${name}"` }).pipe(
    Stream.filter((fn) => fn.name === name),
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? head.value : undefined)),
  );

const observeFunction = Effect.fn(function* (input: {
  functionId?: string;
  folderId: string;
  name: string;
}) {
  if (input.functionId !== undefined) {
    const byId = yield* getFunction(input.functionId);
    if (byId !== undefined) return byId;
  }
  return yield* findByName(input.folderId, input.name);
});

const latestVersion = (functionId: string) =>
  functions
    .getVersionByTag({ functionId, tag: "$latest" })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** A service account in the folder, by name. */
const findServiceAccount = (folderId: string, name: string) =>
  iam.listServiceAccounts.items({ folderId, filter: `name="${name}"` }).pipe(
    Stream.filter((account) => account.name === name),
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? head.value : undefined)),
  );

/** Ensure the service account Alchemy creates for a function. */
const ensureServiceAccount = Effect.fn(function* (input: {
  folderId: string;
  name: string;
  labels: Record<string, string>;
  serviceAccountId?: string;
}) {
  const byName = () =>
    iam.listServiceAccounts
      .items({ folderId: input.folderId, filter: `name="${input.name}"` })
      .pipe(
        Stream.filter((account) => account.name === input.name),
        Stream.runHead,
        Effect.map((head) => (head._tag === "Some" ? head.value : undefined)),
      );
  if (input.serviceAccountId !== undefined) {
    const existing = yield* iam
      .getServiceAccount({ serviceAccountId: input.serviceAccountId })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    if (existing !== undefined) return existing.id;
  }
  const found = yield* byName();
  if (found !== undefined) return found.id;
  const started = yield* iam.createServiceAccount({
    folderId: input.folderId,
    name: input.name,
    description: "Runs an Alchemy-managed Cloud Function",
    labels: input.labels,
  });
  yield* waitOperation(started, { timeout: "1 minute" }).pipe(
    Effect.catchTag("YandexCloud.OperationAlreadyExists", () => Effect.void),
  );
  const created = yield* byName();
  if (created === undefined) return yield* new FunctionNotResolved({ resourceName: input.name });
  return created.id;
});

const deleteServiceAccount = (serviceAccountId: string) =>
  iam.deleteServiceAccount({ serviceAccountId }).pipe(
    Effect.flatMap((op) => waitOperation(op, { timeout: "1 minute" })),
    Effect.catchTag("NotFound", () => Effect.void),
  );

const toAttrs = (
  fn: functions.Function,
  extra: Omit<
    Function["Attributes"],
    "functionId" | "functionName" | "folderId" | "url" | "labels"
  >,
): Function["Attributes"] => ({
  functionId: fn.id,
  functionName: fn.name,
  folderId: fn.folderId,
  url: fn.httpInvokeUrl || `https://functions.yandexcloud.net/${fn.id}`,
  labels: stripInternalLabels(fn.labels),
  ...extra,
});

export const FunctionProvider = () =>
  Provider.succeed(Function, {
    stables: ["functionId", "folderId", "url"],

    diff: Effect.fn(function* ({ news, output }) {
      if (!isResolved(news) || output === undefined || news.main === undefined) return undefined;
      // A code-only change leaves the props untouched; hash the bundle so it
      // still surfaces as an update.
      const bundled = yield* bundleFunction(news);
      if (!output.versionHash.startsWith(bundled.hash.slice(0, 16))) {
        return { action: "update" } as const;
      }
      return undefined;
    }),

    list: () =>
      Effect.gen(function* () {
        const { folderId } = yield* YandexCloudEnvironment.current;
        const all = yield* functions.listFunctions.items({ folderId }).pipe(
          Stream.runCollect,
          Effect.map((chunk) => Array.from(chunk)),
        );
        return all
          .filter((fn) => isAlchemyOwned(fn.labels))
          .map((fn) =>
            toAttrs(fn, {
              versionId: "",
              serviceAccountId: "",
              managedServiceAccount: false,
              public: false,
              accessBindings: [],
              versionHash: "",
            }),
          );
      }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { folderId } = yield* YandexCloudEnvironment.current;
      const name = output?.functionName ?? (yield* toName(id, olds?.name));
      const fn = yield* observeFunction({ functionId: output?.functionId, folderId, name });
      if (fn === undefined) return undefined;
      const version = yield* latestVersion(fn.id);
      const attrs = toAttrs(fn, {
        versionId: version?.id ?? output?.versionId ?? "",
        serviceAccountId: version?.serviceAccountId ?? output?.serviceAccountId ?? "",
        managedServiceAccount: output?.managedServiceAccount ?? false,
        public: output?.public ?? false,
        accessBindings: output?.accessBindings ?? [],
        versionHash: output?.versionHash ?? "",
      });
      return (yield* hasAlchemyLabels(id, fn.labels)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output, bindings, session }) {
      const { folderId } = yield* YandexCloudEnvironment.current;
      const stack = yield* Stack;
      const name = yield* toName(id, news.name ?? output?.functionName);
      const labels = yield* desiredLabels(id, news.labels);
      const description = news.description ?? "";
      const hostBindings = activeBindings(bindings as ReadonlyArray<ResourceBinding<HostBinding>>);

      // Observe — the recorded id first, then the name in the folder.
      let fn = yield* observeFunction({
        functionId: output?.functionId,
        folderId,
        name: output?.functionName ?? name,
      });

      // Ensure — create the function (it has no version yet).
      const createdHere = fn === undefined;
      if (fn === undefined) {
        const started = yield* functions.createFunction({ folderId, name, description, labels });
        yield* waitOperation(started, { timeout: "2 minutes" }).pipe(
          Effect.catchTag("YandexCloud.OperationAlreadyExists", () => Effect.void),
        );
        fn = yield* findByName(folderId, name);
        if (fn === undefined) return yield* new FunctionNotResolved({ resourceName: name });
      }

      // A deploy that creates the function and then fails part-way removes
      // what it created: the engine records no output for it, so it would
      // never delete them, and the next attempt may claim a new name. That
      // holds on an update too, when the recorded function was gone.
      const created = fn;
      const cleanup = !createdHere
        ? Effect.void
        : Effect.gen(function* () {
            yield* functions.deleteFunction({ functionId: created.id }).pipe(
              Effect.flatMap((op) => waitOperation(op, { timeout: "2 minutes" })),
              Effect.catchTag("NotFound", () => Effect.void),
            );
            yield* deleteSecretEnv(folderId, secretEnvName(created.id));
            if (news.serviceAccountId === undefined) {
              const account = yield* findServiceAccount(folderId, name.slice(0, 63));
              if (account !== undefined) yield* deleteServiceAccount(account.id);
            }
          }).pipe(Effect.ignore);

      return yield* Effect.gen(function* () {
        let fn = created;
        // Sync — name, description and labels against the observed function.
        const { upsert, removed } = diffLabels(labelRecord(fn.labels), labels);
        const mask = [
          ...(fn.name !== name ? ["name"] : []),
          ...(fn.description !== description ? ["description"] : []),
          ...(upsert.length > 0 || removed.length > 0 ? ["labels"] : []),
        ];
        if (mask.length > 0) {
          const started = yield* functions.updateFunction({
            functionId: fn.id,
            updateMask: mask.join(","),
            name,
            description,
            labels,
          });
          yield* waitOperation(started, { timeout: "2 minutes" });
          fn = (yield* getFunction(fn.id)) ?? fn;
        }

        // Identity — the service account the function runs as.
        const managedServiceAccount = news.serviceAccountId === undefined;
        const serviceAccountId =
          news.serviceAccountId ??
          (yield* ensureServiceAccount({
            folderId,
            name: `${name}`.slice(0, 63),
            labels,
            serviceAccountId: output?.managedServiceAccount ? output.serviceAccountId : undefined,
          }));

        // Grants — the roles bindings ask for, each on its own resource.
        const accessBindings = normalizeGrants(
          hostBindings.flatMap((binding) => (binding.data?.accessBindings ?? []) as AccessGrant[]),
        );
        yield* syncGrants({
          subject: { type: "serviceAccount", id: serviceAccountId },
          desired: accessBindings,
          previous:
            output?.serviceAccountId === serviceAccountId ? (output?.accessBindings ?? []) : [],
        });

        // Environment — Alchemy's, the bindings', then the user's.
        const env: Record<string, unknown> = {
          ...hostBindings.reduce<Record<string, unknown>>(
            (all, binding) => ({ ...all, ...binding.data?.env }),
            {},
          ),
          ALCHEMY_STACK_NAME: stack.name,
          ALCHEMY_STAGE: stack.stage,
          ALCHEMY_PHASE: "runtime",
          ...news.env,
        };
        const mode = news.secretEnv ?? "lockbox";
        const { plain, secret } = splitSecretEnv(env);
        const secrets = yield* syncSecretEnv({
          folderId,
          name: secretEnvName(fn.id),
          secret: mode === "lockbox" ? secret : {},
          serviceAccountId,
          labels,
          description: `Secret environment of the Cloud Function ${name}`,
        });
        const environment = Object.fromEntries(
          Object.entries(mode === "lockbox" ? plain : { ...plain, ...secret })
            .map(([key, value]) => [key, envString(value)] as const)
            .filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
        );

        // Version — a new one only when code or settings changed.
        const bundled = yield* bundleFunction(news);
        const runtime = news.runtime ?? DEFAULT_RUNTIME;
        const memory = news.memory ?? 128;
        const timeoutSeconds = toWireSeconds(news.timeout ?? "10 seconds") ?? 10;
        const concurrency = news.concurrency ?? 1;
        const settingsHash = yield* sha256Object({
          runtime,
          memory,
          timeoutSeconds,
          concurrency,
          serviceAccountId,
          environment: Object.fromEntries(
            Object.entries(environment).map(([key, value]) => [
              key,
              Redacted.value(Redacted.make(value)),
            ]),
          ),
          secrets,
        });
        const versionHash = `${bundled.hash.slice(0, 16)}:${settingsHash.slice(0, 16)}`;
        let version = yield* latestVersion(fn.id);
        if (version === undefined || output?.versionHash !== versionHash) {
          const archive = yield* zipFiles([
            { path: "index.js", content: bundled.code },
            { path: "package.json", content: PACKAGE_JSON },
          ]);
          const content = yield* Effect.sync(() => Buffer.from(archive).toString("base64"));
          if (archive.byteLength > MAX_INLINE_CONTENT_BYTES) {
            return yield* new FunctionBundleFailed({
              message: `The bundle is ${archive.byteLength} bytes; Cloud Functions takes at most ${MAX_INLINE_CONTENT_BYTES} inline.`,
            });
          }
          const started = yield* functions.createVersion({
            functionId: fn.id,
            runtime,
            entrypoint: "index.handler",
            resources: { memory: String(memory * 1024 * 1024) },
            executionTimeout: `${timeoutSeconds}s`,
            concurrency: String(concurrency),
            serviceAccountId,
            environment,
            secrets,
            content,
          });
          yield* waitOperation(started, { timeout: "5 minutes" });
          version = yield* latestVersion(fn.id);
          if (version === undefined) return yield* new FunctionNotResolved({ resourceName: name });
        }

        // Access — anyone may call a public function.
        const isPublic = news.public ?? false;
        if (isPublic || output?.public) {
          yield* updateResourceGrants(
            { type: "serverless.function", id: fn.id },
            { type: "system", id: "allUsers" },
            isPublic
              ? { add: [FUNCTION_INVOKER], remove: [] }
              : { add: [], remove: [FUNCTION_INVOKER] },
          );
        }

        yield* session.note(fn.httpInvokeUrl);
        return toAttrs(fn, {
          versionId: version.id,
          serviceAccountId,
          managedServiceAccount,
          public: isPublic,
          accessBindings,
          versionHash,
        });
      }).pipe(Effect.onError(() => cleanup));
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* functions.deleteFunction({ functionId: output.functionId }).pipe(
        Effect.flatMap((op) => waitOperation(op, { timeout: "2 minutes" })),
        Effect.catchTag("NotFound", () => Effect.void),
      );
      yield* deleteSecretEnv(output.folderId, secretEnvName(output.functionId));
      if (output.managedServiceAccount) {
        // Deleting the account removes the roles it holds, everywhere.
        yield* deleteServiceAccount(output.serviceAccountId);
      } else {
        yield* syncGrants({
          subject: { type: "serviceAccount", id: output.serviceAccountId },
          desired: [],
          previous: output.accessBindings,
        });
      }
    }),
  });
