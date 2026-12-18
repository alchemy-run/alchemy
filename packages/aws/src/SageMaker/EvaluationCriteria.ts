import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags, type Tags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as EffectStream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export class EvaluationCriteriaUnexpectedResponse extends Data.TaggedError(
  "EvaluationCriteriaUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/**
 * One way a criteria scores a response: a built-in evaluator such as
 * `Builtin.Correctness`, or your own evaluator.
 */
export interface EvaluationCriteriaScorer {
  /** A built-in evaluator, such as `"Builtin.Correctness"`. */
  BuiltInEvaluator?: string;
  /** Your own evaluator, as SageMaker's evaluation criteria schema defines it. */
  Evaluator?: unknown;
}

/**
 * The evaluation criteria document (SageMaker's `AWS/EvaluationCriteria`
 * schema, version 0.1.0). Exactly one of `CustomBenchmark` or
 * `PublicBenchmark`.
 */
export interface EvaluationCriteriaDocument {
  /**
   * Version of the criteria schema.
   * @default "0.1.0"
   */
  SchemaVersion?: string;
  /** Score responses with your own scorers, optionally on your own dataset. */
  CustomBenchmark?: {
    /** The scorers to run. At least one. */
    Scorers: EvaluationCriteriaScorer[];
    /** The dataset to evaluate on, as an `S3Uri` or a hub `DatasetArn`. */
    Dataset?: { S3Uri?: string; DatasetArn?: string };
  };
  /** Evaluate on a public benchmark, as SageMaker's schema defines it. */
  PublicBenchmark?: Record<string, unknown>;
}

export interface EvaluationCriteriaProps {
  /**
   * Name of the hub to store the criteria in. Changing it replaces the
   * criteria.
   */
  hubName: string;
  /**
   * Name of the criteria in the hub. Up to 63 letters, numbers and hyphens.
   * Changing it replaces the criteria.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * Version of the criteria, as `major.minor.patch`. Changing it replaces
   * the criteria.
   * @default "1.0.0"
   */
  version?: string;
  /**
   * The criteria document. Hub content can't be edited, so changing it
   * replaces the criteria.
   */
  document: EvaluationCriteriaDocument;
  /** The name shown for the criteria in SageMaker Studio. */
  displayName?: string;
  /** A description of the criteria. */
  description?: string;
  /**
   * Tags to associate with the criteria. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface EvaluationCriteria extends Resource<
  "AWS.SageMaker.EvaluationCriteria",
  EvaluationCriteriaProps,
  {
    /**
     * Versioned ARN of the criteria. Pass it as `EvalCriteriaArn` to model
     * monitors and leaderboard candidates.
     */
    evaluationCriteriaArn: string;
    /** Name of the hub the criteria is stored in. */
    hubName: string;
    /** Name of the criteria in the hub. */
    name: string;
    /** Version of the criteria. */
    version: string;
  },
  never,
  Providers
> {}

/**
 * Evaluation criteria stored in a private SageMaker hub: what a model
 * monitor or leaderboard scores a model's responses with.
 *
 * Hub content can't be edited, so every change except tags replaces the
 * criteria with a new one.
 *
 * ### Creating Evaluation Criteria
 * **Example:** Score Correctness with a Built-in Evaluator
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const hub = yield* AWS.SageMaker.Hub("Evals", {});
 * const criteria = yield* AWS.SageMaker.EvaluationCriteria("Correctness", {
 *   hubName: hub.hubName,
 *   description: "Is the answer correct?",
 *   document: {
 *     CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] },
 *   },
 * });
 * ```
 *
 * ### Using the Criteria
 * **Example:** Monitor a Bedrock Model
 * ```typescript
 * const monitor = yield* AWS.SageMaker.ModelMonitorConfig("NovaQuality", {
 *   monitoringSource: { BedrockModel: { ModelId: "amazon.nova-lite-v1:0" } },
 *   evalCriteria: {
 *     EvalCriteriaArn: criteria.evaluationCriteriaArn,
 *     Sampling: { SamplingPercentage: 5 },
 *   },
 *   scheduleExpression: "rate(1 day)",
 *   roleArn: role.roleArn,
 * });
 * ```
 *
 * @resource
 */
export const EvaluationCriteria = Resource<EvaluationCriteria>("AWS.SageMaker.EvaluationCriteria");

const SUBTYPE = "AWS/EvaluationCriteria";
// The hub content envelope's schema; the criteria's own is SchemaVersion.
const DOCUMENT_SCHEMA_VERSION = "2.0.0";

const createCriteriaName = (id: string, props: { name?: string | undefined }) =>
  props.name ? Effect.succeed(props.name) : createPhysicalName({ id, maxLength: 63 });

const readCriteria = Effect.fn(function* (hubName: string, name: string, version: string) {
  const described = yield* sagemaker
    .describeHubContent({
      HubName: hubName,
      HubContentType: "JsonDoc",
      HubContentName: name,
      HubContentVersion: version,
    })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.undefined));
  if (described === undefined) return undefined;
  return {
    evaluationCriteriaArn: described.HubContentArn,
    hubName,
    name: described.HubContentName,
    version: described.HubContentVersion,
  } satisfies EvaluationCriteria["Attributes"];
});

const fetchCriteriaTags = Effect.fn(function* (arn: string) {
  const tags = yield* sagemaker.listTags.items({ ResourceArn: arn }).pipe(
    EffectStream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );
  return Object.fromEntries(
    tags.flatMap((tag) => (tag.Key !== undefined ? [[tag.Key, tag.Value ?? ""]] : [])),
  );
});

/**
 * Tags belong to the hub content, not one version: the tagging APIs reject
 * a versioned ARN.
 */
const taggableArn = (versionedArn: string) => versionedArn.replace(/\/[^/]+$/, "");

/** The document as SageMaker stores it: it fills in the schema version. */
const withSchemaVersion = (document: EvaluationCriteriaDocument) => ({
  SchemaVersion: "0.1.0",
  ...document,
});

export const EvaluationCriteriaProvider = () =>
  Provider.effect(
    EvaluationCriteria,
    Effect.gen(function* () {
      return {
        stables: ["evaluationCriteriaArn", "hubName", "name", "version"],
        read: Effect.fn(function* ({ id, olds, output }) {
          if (olds === undefined && output === undefined) return undefined;
          const hubName = output?.hubName ?? olds?.hubName;
          if (hubName === undefined) return undefined;
          const attrs = yield* readCriteria(
            hubName,
            output?.name ?? (yield* createCriteriaName(id, olds ?? {})),
            output?.version ?? olds?.version ?? "1.0.0",
          );
          if (!attrs) return undefined;
          const tags = yield* fetchCriteriaTags(taggableArn(attrs.evaluationCriteriaArn));
          return (yield* hasAlchemyTags(id, tags as Tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return;
          if (olds === undefined) return;
          // Hub content can't be edited: everything but tags replaces. The
          // name is compared against the deployed one so a change in the name
          // generator never replaces the criteria.
          const oldName = output?.name ?? (yield* createCriteriaName(id, olds));
          const identity = (props: EvaluationCriteriaProps, name: string) =>
            JSON.stringify([
              props.hubName,
              name,
              props.version ?? "1.0.0",
              withSchemaVersion(props.document),
              props.displayName ?? "",
              props.description ?? "",
            ]);
          if (identity(olds, oldName) !== identity(news, news.name ?? oldName)) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* createCriteriaName(id, news));
          const version = news.version ?? "1.0.0";
          const desiredTags = { ...(yield* createInternalTags(id)), ...news.tags };

          // Observe, then ensure. ResourceInUse means this version was
          // imported by a concurrent run; the re-read below picks it up.
          let attrs = yield* readCriteria(news.hubName, name, version);
          if (attrs === undefined) {
            yield* sagemaker
              .importHubContent({
                HubName: news.hubName,
                HubContentName: name,
                HubContentVersion: version,
                HubContentType: "JsonDoc",
                DocumentSchemaVersion: DOCUMENT_SCHEMA_VERSION,
                HubContentDocument: JSON.stringify({
                  SubType: SUBTYPE,
                  JsonContent: JSON.stringify(withSchemaVersion(news.document)),
                }),
                HubContentDisplayName: news.displayName,
                HubContentDescription: news.description,
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(Effect.catchTag("ResourceInUse", () => Effect.void));
            attrs = yield* readCriteria(news.hubName, name, version);
          }
          if (attrs === undefined) {
            return yield* new EvaluationCriteriaUnexpectedResponse({
              message: `evaluation criteria ${name} ${version} was not found after import`,
            });
          }

          // Sync tags against the observed ones.
          const tagArn = taggableArn(attrs.evaluationCriteriaArn);
          const { removed, upsert } = diffTags(yield* fetchCriteriaTags(tagArn), desiredTags);
          if (removed.length > 0) {
            yield* sagemaker.deleteTags({ ResourceArn: tagArn, TagKeys: removed });
          }
          if (upsert.length > 0) {
            yield* sagemaker.addTags({ ResourceArn: tagArn, Tags: upsert });
          }

          yield* session.note(attrs.evaluationCriteriaArn);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* sagemaker
            .deleteHubContent({
              HubName: output.hubName,
              HubContentType: "JsonDoc",
              HubContentName: output.name,
              HubContentVersion: output.version,
            })
            .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));
        }),
      };
    }),
  );
