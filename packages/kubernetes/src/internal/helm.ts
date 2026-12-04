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
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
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
 * error). Helm lifecycle hooks are excluded unless requested (see
 * {@link isHelmHook}).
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
      const args = [
        "template",
        options.releaseName,
        options.chart,
        "--namespace",
        options.namespace,
      ];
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
        yield* fs.writeFileString(valuesFile, valuesJson);
        args.push("--values", valuesFile);
      }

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
        // A spawn failure (almost always ENOENT) means the helm CLI itself is
        // missing — a machine-setup problem, not a resource error.
        Effect.catch((cause) =>
          Effect.die(
            new Error(
              `Failed to run '${bin}': ${globalThis.String(cause)}. Kubernetes.HelmChart renders charts with the local helm CLI; if it isn't installed, install it (https://helm.sh/docs/intro/install/) or point HELM_BIN at the binary.`,
            ),
          ),
        ),
      );

      if (result.exitCode !== 0) {
        const detail =
          `helm ${args.join(" ")} exited with code ${globalThis.String(result.exitCode)}: ` +
          (secrets.length || options.hooks
            ? "(stderr omitted for protected chart)"
            : result.stderr.trim());
        return yield* Effect.failSync(
          () => new HelmError({ message: redactJson(detail, secrets) }),
        );
      }

      return yield* parseRenderedManifests(options.chart, result.stdout, secrets, options.hooks);
    }),
  );
});

/** Hook events implemented by HelmChart; test and rollback aren't deployment events. */
export const hookPhases = [
  "pre-install",
  "post-install",
  "pre-upgrade",
  "post-upgrade",
  "pre-delete",
  "post-delete",
] as const;
const HookPhase = Schema.Literals(hookPhases);
export type HookPhase = typeof HookPhase.Type;
const isSupportedPhase = Schema.is(HookPhase);
const isHelmPhase = Schema.is(
  Schema.Literals([...hookPhases, "pre-rollback", "post-rollback", "test", "test-success"]),
);

export const hookEvents = (value: string) =>
  String.split(value, ",").map((event) => String.toLowerCase(String.trim(event)));

export const isHelmHook = (object: KubernetesObjectDefinition): boolean =>
  object.metadata.annotations?.["helm.sh/hook"] !== undefined;

export const supportedHookPhases = (annotation: string): HookPhase[] => {
  const events = hookEvents(annotation);
  return events.every(isHelmPhase) ? events.filter(isSupportedPhase) : [];
};

const OpenFields = Schema.Record(Schema.String, Schema.Unknown);
const decodeHeader = Schema.decodeUnknownResult(
  Schema.StructWithRest(
    Schema.Struct({ apiVersion: Schema.NonEmptyString, kind: Schema.NonEmptyString }),
    [OpenFields],
  ),
);
const decodeMetadata = Schema.decodeUnknownResult(
  Schema.StructWithRest(
    Schema.Struct({
      name: Schema.optionalKey(Schema.NonEmptyString),
      namespace: Schema.optionalKey(Schema.NonEmptyString),
      annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
    [OpenFields],
  ),
);

/**
 * Parse `helm template` output (multi-document YAML) into definitions.
 * Hook-annotated objects are dropped by default, independently of the Helm CLI.
 *
 * `secrets` scrubs credentials out of parser and validation diagnostics.
 * Parsed objects stay plain; callers pass the same list to the request
 * scrubber.
 */
export const parseRenderedManifests = (
  chart: string,
  rendered: string,
  secrets: readonly string[] = [],
  includeHooks = false,
): Effect.Effect<Array<KubernetesObjectDefinition>, HelmError> =>
  Effect.try({
    try: () => parseRenderedManifestsSync(chart, rendered, secrets, includeHooks),
    catch: (cause) =>
      cause instanceof HelmError
        ? cause
        : new HelmError({
            message: redactJson(
              `Failed to parse rendered manifests from chart '${chart}'`,
              secrets,
            ),
          }),
  });

const parseRenderedManifestsSync = (
  chart: string,
  rendered: string,
  secrets: readonly string[],
  includeHooks: boolean,
): Array<KubernetesObjectDefinition> => {
  const fail = (message: string): never => {
    throw new HelmError({ message: redactJson(message, secrets) });
  };
  // Helm 4 writes OCI pull metadata to stdout before the rendered YAML.
  // Strip only that exact leading preamble; chart output remains subject to
  // the same strict Kubernetes object validation below.
  const manifests = chart.startsWith("oci://")
    ? rendered.replace(/^Pulled: [^\r\n]+\r?\nDigest: [^\r\n]+\r?\n(?=---(?:\r?\n|$))/, "")
    : rendered;
  const documents = YAML.parseAllDocuments(manifests);
  const objects: Array<KubernetesObjectDefinition> = [];
  for (const [index, document] of documents.entries()) {
    // Never include YAML, SchemaIssue values or parser messages in diagnostics:
    // rendered values can contain transformations of the original secrets.
    const documentLabel = `Chart '${chart}', document ${index + 1}`;
    if (document.errors.length > 0) {
      fail(`Failed to parse rendered manifests from chart '${chart}' at document ${index + 1}`);
    }
    const value: unknown = document.toJS();
    if (value === null || value === undefined) continue;
    if (typeof value !== "object" || Array.isArray(value))
      fail(`${documentLabel} is a non-object YAML document`);
    const header = decodeHeader(value);
    if (Result.isFailure(header))
      return fail(`${documentLabel} rendered an object without apiVersion/kind`);
    const metadata = decodeMetadata(header.success.metadata);
    if (Result.isFailure(metadata))
      return fail(`${documentLabel} has invalid metadata (name, namespace, labels or annotations)`);
    const { name, ...rest } = metadata.success;
    const annotation = rest.annotations?.["helm.sh/hook"];
    if (annotation !== undefined && (!includeHooks || supportedHookPhases(annotation).length === 0))
      continue;
    if (name === undefined)
      return fail(
        `${documentLabel} is without metadata.name; a concrete name is required (generateName is not supported)`,
      );
    objects.push({ ...header.success, metadata: { ...rest, name } });
  }
  return objects;
};
