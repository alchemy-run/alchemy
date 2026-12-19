import { unwrapRedacted } from "alchemy/Util/data";
import { collectRedactedSecrets, redactJson } from "alchemy/Util/Redaction";
/**
 * Internal Helm rendering for `Kubernetes.HelmChart`.
 *
 * Renders a chart to plain Kubernetes objects with the local `helm` CLI
 * (`helm template` — pure local templating, no cluster connection, no
 * in-cluster release records), so the rendered objects flow through the same
 * server-side-apply machinery as `Kubernetes.Manifest` and the workload platforms.
 * Mirrors the `Docker` service's local-CLI dependency: the `helm` binary
 * must be installed on the deploying machine (`HELM_BIN` overrides the
 * binary path).
 */
import * as BigInts from "effect/BigInt";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as YAML from "yaml";
import type { KubernetesObjectDefinition } from "../Objects.ts";

/** A Helm invocation or render failure (bad chart ref, template error, …). */
export class HelmError extends Data.TaggedError("HelmError")<{
  readonly message: string;
}> {}

const HelmBin = Config.String("HELM_BIN").pipe(Effect.orElseSucceed(() => "helm"));

export interface RenderHelmChartOptions {
  /**
   * Chart reference: a repository chart name (with `repo`), an
   * `oci://` reference, or a local chart directory path.
   */
  chart: string;
  /** Classic chart repository URL (`--repo`). */
  repo?: string | undefined;
  /** Chart version (`--version`). */
  version?: string | undefined;
  /** Release name the chart's templates render with (`.Release.Name`). */
  releaseName: string;
  /** Namespace the chart renders into (`.Release.Namespace`). */
  namespace: string;
  /** Values passed to the chart (written to a temp values file). */
  values?: Record<string, unknown> | undefined;
  /**
   * Render objects from the chart's `crds/` directory too
   * (`--include-crds`).
   * @default true
   */
  includeCrds?: boolean | undefined;
  /** Render hook objects for the lifecycle executor, never the managed graph. */
  hooks?: boolean | undefined;
  /** Set .Release.IsUpgrade when re-rendering an upgrade. */
  isUpgrade?: boolean | undefined;
}

/**
 * Render a chart with `helm template` and parse the
 * multi-document YAML output into object definitions. Every rendered object
 * must carry `apiVersion`, `kind`, and `metadata.name` (server-side apply
 * needs a name; `generateName`-only objects are rejected with a clear
 * error). Helm lifecycle hooks are separate from ordinary managed objects.
 */
export const renderHelmChart = Effect.fn(function* (options: RenderHelmChartOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const bin = yield* HelmBin;
  const secrets = yield* Effect.sync(() =>
    options.values === undefined ? [] : collectRedactedSecrets(options.values),
  );

  // The values file holds unwrapped credentials. Close this scope when the
  // render finishes, including on helm or parse failure, so the file is removed.
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const args = ["template", "--namespace", options.namespace];
      if (!options.hooks) args.push("--no-hooks");
      if (options.isUpgrade) args.push("--is-upgrade");
      if (options.repo !== undefined) {
        args.push("--repo", options.repo);
      }
      if (options.version !== undefined) {
        args.push("--version", options.version);
      }
      if (options.includeCrds ?? true) {
        args.push("--include-crds");
      }
      if (options.values !== undefined && Object.keys(options.values).length > 0) {
        // JSON is valid YAML, so the literal values object round-trips through
        // a temp values file without a YAML serializer.
        const dir = yield* fs.makeTempDirectoryScoped({
          prefix: "alchemy-helm-",
        });
        const valuesFile = path.join(dir, "values.json");
        // JSON.stringify(Redacted) emits the display placeholder. Unwrap at the
        // values file; the chart props stay wrapped for plan and state.
        const valuesJson = yield* Effect.sync(() => JSON.stringify(unwrapRedacted(options.values)));
        yield* fs.writeFileString(valuesFile, valuesJson, { mode: 0o600 });
        args.push("--values", valuesFile);
      }

      args.push("--", options.releaseName, options.chart);
      const result = yield* ChildProcess.make(bin, args, {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        detached: false,
        extendEnv: true,
      }).pipe(
        (command) => spawner.spawn(command),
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
        // Scope the child to this render so it isn't tied to (and killed by)
        // an enclosing scope that closes before helm exits.
        Effect.scoped,
        // Never retain command arguments, output or causes that may carry
        // transformed template values. Interruption still closes child scope.
        Effect.mapError(
          () =>
            new HelmError({
              message:
                "Could not run the local Helm CLI; verify Helm is installed and HELM_BIN is executable",
            }),
        ),
      );

      if (result.exitCode !== 0) {
        const detail =
          secrets.length || options.hooks
            ? "(stderr omitted for protected chart)"
            : result.stderr.trim().slice(0, 1000);
        return yield* new HelmError({
          message: redactJson(
            `helm template exited with code ${result.exitCode}: ${detail}`,
            secrets,
          ),
        });
      }

      return yield* parseRenderedManifests(options.chart, result.stdout, secrets, options.hooks);
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: "5 minutes",
      orElse: () => Effect.fail(new HelmError({ message: "Timed out rendering the Helm chart" })),
    }),
  );
});

/** Alchemy's Helm lifecycle. Rollback/test are Helm events but not deployment phases. */
export const helmPhases = {
  install: { before: "pre-install", after: "post-install" },
  upgrade: { before: "pre-upgrade", after: "post-upgrade" },
  delete: { before: "pre-delete", after: "post-delete" },
} as const;
type Transition = "Install" | "Upgrade" | "Repair" | "Adopt" | "Disabled";

/** The single place that decides which operations are part of this transition. */
export const chartTransition = (
  enabled: boolean,
  changed: boolean,
  hasOutput: boolean,
  hasPriorProps: boolean,
  prior?: { readonly revision: number; readonly isUpgrade: boolean },
) => {
  const tag: Transition = !enabled
    ? "Disabled"
    : !hasOutput
      ? "Install"
      : !hasPriorProps
        ? "Adopt"
        : changed
          ? "Upgrade"
          : "Repair";
  const revision = prior?.revision ?? 0;
  return Match.value<Transition>(tag).pipe(
    Match.when(
      "Install",
      () =>
        ({
          phases: helmPhases.install,
          isUpgrade: false,
          revision: revision + 1,
          snapshot: "install",
        }) as const,
    ),
    Match.when(
      "Upgrade",
      () =>
        ({
          phases: helmPhases.upgrade,
          isUpgrade: true,
          revision: revision + 1,
          snapshot: "install",
        }) as const,
    ),
    Match.when(
      Match.is("Repair", "Adopt"),
      () =>
        ({
          phases: undefined,
          isUpgrade: prior?.isUpgrade ?? false,
          revision,
          snapshot: "preserve",
        }) as const,
    ),
    Match.when(
      "Disabled",
      () =>
        ({
          phases: undefined,
          isUpgrade: false,
          revision,
          snapshot: "disable",
        }) as const,
    ),
    Match.exhaustive,
  );
};

const phaseNames = Object.values(helmPhases).flatMap(({ before, after }) => [before, after]);
const HookPhase = Schema.Literals(phaseNames);
export type HookPhase = typeof HookPhase.Type;
const isSupportedPhase = Schema.is(HookPhase);
const isHelmPhase = Schema.is(
  Schema.Literals([...phaseNames, "pre-rollback", "post-rollback", "test", "test-success"]),
);
export const hookDeletionPolicies = {
  beforeCreation: "before-hook-creation",
  failed: "hook-failed",
  succeeded: "hook-succeeded",
} as const;
const HookPolicy = Schema.Literals(Object.values(hookDeletionPolicies));
const isHookPolicy = Schema.is(HookPolicy);
const annotationKeys = {
  event: "helm.sh/hook",
  weight: "helm.sh/hook-weight",
  deletePolicy: "helm.sh/hook-delete-policy",
} as const;
const tokens = (value: string) =>
  String.split(value, ",").map((event) => String.toLowerCase(String.trim(event)));

// Helm's strconv.Atoi is a signed native integer. In our 64-bit runtimes a
// decimal outside the int64 bounds, whitespace or invalid syntax becomes zero.
const hookWeight = (input: string | undefined) =>
  input !== undefined && /^[+-]?\d+$/.test(input)
    ? BigInts.fromString(input).pipe(
        Option.filter((n) => n >= -(1n << 63n) && n < 1n << 63n),
        Option.getOrElse(() => 0n),
      )
    : 0n;

export const readHookAnnotations = (annotations: Record<string, string> | undefined) => {
  const annotation = annotations?.[annotationKeys.event];
  if (annotation === undefined) return undefined;
  const events = tokens(annotation);
  const policy = annotations?.[annotationKeys.deletePolicy];
  return {
    phases: new Set(events.every(isHelmPhase) ? events.filter(isSupportedPhase) : []),
    weight: hookWeight(annotations?.[annotationKeys.weight]),
    policies: new Set<typeof HookPolicy.Type>(
      policy === undefined
        ? [hookDeletionPolicies.beforeCreation]
        : tokens(policy).filter(isHookPolicy),
    ),
  };
};
export type HelmHookSettings = NonNullable<ReturnType<typeof readHookAnnotations>>;

const OpenFields = Schema.Record(Schema.String, Schema.Unknown);
const StringMap = Schema.Record(Schema.String, Schema.String);
const RenderedMetadata = Schema.StructWithRest(
  Schema.Struct({
    name: Schema.optionalKey(Schema.NonEmptyString),
    namespace: Schema.optionalKey(Schema.NonEmptyString),
    annotations: Schema.optionalKey(StringMap),
    labels: Schema.optionalKey(StringMap),
  }),
  [OpenFields],
);
const decodeManifest = Schema.decodeUnknownResult(
  Schema.StructWithRest(
    Schema.Struct({
      apiVersion: Schema.NonEmptyString,
      kind: Schema.NonEmptyString,
      metadata: RenderedMetadata,
    }),
    [OpenFields],
  ),
);

export type RenderedHelmChart = {
  objects: KubernetesObjectDefinition[];
  hooks: { declaration: KubernetesObjectDefinition; settings: HelmHookSettings }[];
};

/**
 * Decode the open Kubernetes envelope of each YAML document without leaking
 * rejected content. Keep yaml's stream/tag/alias semantics: Effect 4.2's
 * unstable Yaml.parseAll changes merge-key and alias expansion behavior.
 */
export const parseRenderedManifests = (
  chart: string,
  rendered: string,
  secrets: readonly string[] = [],
  includeHooks = false,
): Effect.Effect<RenderedHelmChart, HelmError> => {
  const fail = (message: string) => new HelmError({ message: redactJson(message, secrets) });
  // Helm 4 writes OCI pull metadata to stdout before the rendered YAML.
  const manifests = chart.startsWith("oci://")
    ? rendered.replace(/^Pulled: [^\r\n]+\r?\nDigest: [^\r\n]+\r?\n(?=---(?:\r?\n|$))/, "")
    : rendered;
  return Effect.suspend(() =>
    Effect.fromResult(
      Result.gen(function* () {
        const documents = yield* Result.try({
          try: () => YAML.parseAllDocuments(manifests),
          catch: () => fail(`Failed to parse rendered manifests from chart '${chart}'`),
        });
        const output: RenderedHelmChart = { objects: [], hooks: [] };
        for (const [index, document] of documents.entries()) {
          const label = `Chart '${chart}', document ${index + 1}`;
          const parseError = () =>
            fail(
              `Failed to parse rendered manifests from chart '${chart}' at document ${index + 1}`,
            );
          if (document.errors.length) return yield* Result.fail(parseError());
          const value: unknown = yield* Result.try({
            try: () => document.toJS(),
            catch: parseError,
          });
          if (value === null || value === undefined) continue;
          if (typeof value !== "object" || Array.isArray(value))
            return yield* Result.fail(fail(`${label} is a non-object YAML document`));
          const parsed = yield* Result.mapError(decodeManifest(value), () =>
            fail(
              `${label} rendered without apiVersion/kind or with invalid metadata (name, namespace, labels or annotations)`,
            ),
          );
          const { name, ...metadata } = parsed.metadata;
          const settings = readHookAnnotations(metadata.annotations);
          if (settings && (!includeHooks || !settings.phases.size)) continue;
          if (name === undefined)
            return yield* Result.fail(
              fail(
                `${label} is without metadata.name; a concrete name is required (generateName is not supported)`,
              ),
            );
          const declaration = { ...parsed, metadata: { ...metadata, name } };
          if (settings) output.hooks.push({ declaration, settings });
          else output.objects.push(declaration);
        }
        return output;
      }),
    ),
  );
};
