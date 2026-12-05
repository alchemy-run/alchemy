import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  readAgentCoreTags,
  retryWhileConflict,
  syncAgentCoreTags,
} from "./internal.ts";

export interface DatasetProps {
  /**
   * Name of the dataset. If omitted, a deterministic physical name is
   * generated. Changing it replaces the dataset.
   */
  datasetName?: string;
  /**
   * A description of the dataset.
   */
  description?: string;
  /**
   * Where the dataset's first examples come from, passed through to the
   * AgentCore API unchanged: `{ inlineExamples: { examples } }` or
   * `{ s3Source: { s3Uri } }`. Read when the dataset is created: changing
   * it replaces the dataset.
   */
  source?: control.DataSourceType;
  /**
   * The shape of the dataset's examples. Changing it replaces the dataset.
   */
  schemaType?: control.DatasetSchemaType;
  /**
   * The ARN of the KMS key the examples are encrypted with. Changing it
   * replaces the dataset.
   * @default a key the service owns
   */
  kmsKeyArn?: string;
  /**
   * Tags to apply to the dataset.
   */
  tags?: Record<string, string>;
}

export interface Dataset extends Resource<
  "AWS.BedrockAgentCore.Dataset",
  DatasetProps,
  {
    /**
     * The unique identifier of the dataset.
     */
    datasetId: string;
    /**
     * The ARN of the dataset.
     */
    datasetArn: string;
    /**
     * Name of the dataset.
     */
    datasetName: string;
    /**
     * Current status of the dataset (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  DatasetLookup
> {}

/**
 * Props for {@link Dataset.lookup}: find a dataset this stack doesn't
 * manage, in the ambient account and region.
 */
export interface DatasetLookup {
  /** The id of the existing dataset. */
  datasetId: string;
}

/**
 * A dataset of Amazon Bedrock AgentCore: the examples an agent is evaluated
 * against.
 *
 * ### Declaring a dataset
 * **Example:** A dataset to add examples to
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const cases = yield* AWS.BedrockAgentCore.Dataset("RefundCases", {
 *   description: "Refund requests and what should have happened.",
 *   schemaType: "AGENTCORE_EVALUATION_PREDEFINED_V1",
 * });
 * ```
 *
 * @resource
 */
export const Dataset = Resource<Dataset>("AWS.BedrockAgentCore.Dataset");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const DatasetProvider = () =>
  Provider.effect(
    Dataset,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<DatasetProps, "datasetName">,
      ) {
        return props.datasetName ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (datasetId: string) {
        return yield* control
          .getDataset({ datasetId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listDatasets.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.datasets ?? [])
          .find((each) => each.datasetName === name && each.status !== "DELETING");
        return summary === undefined ? undefined : yield* getOrUndefined(summary.datasetId);
      });

      const waitForSettled = Effect.fn(function* (datasetId: string) {
        return yield* getOrUndefined(datasetId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (dataset) => dataset === undefined || !TRANSIENT.has(dataset.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (dataset: control.GetDatasetResponse) => ({
        datasetId: dataset.datasetId,
        datasetArn: dataset.datasetArn,
        datasetName: dataset.datasetName,
        status: dataset.status as string,
      });

      return {
        stables: ["datasetId", "datasetArn", "datasetName"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.datasetName ?? (yield* createName(id, olds));
          if (
            (news.datasetName !== undefined && news.datasetName !== name) ||
            (news.schemaType ?? undefined) !== (olds.schemaType ?? undefined) ||
            (news.kmsKeyArn ?? undefined) !== (olds.kmsKeyArn ?? undefined) ||
            JSON.stringify(news.source ?? null) !== JSON.stringify(olds.source ?? null)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ datasetId }) {
          const dataset = yield* getOrUndefined(datasetId);
          return dataset === undefined || dataset.status === "DELETING"
            ? undefined
            : toAttributes(dataset);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const dataset = output?.datasetId
            ? yield* getOrUndefined(output.datasetId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (dataset === undefined || dataset.status === "DELETING") return undefined;
          const attrs = toAttributes(dataset);
          const tags = yield* readAgentCoreTags(dataset.datasetArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.datasetName ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let dataset = output?.datasetId ? yield* getOrUndefined(output.datasetId) : undefined;
          if (dataset === undefined) dataset = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (dataset === undefined) {
            const created = yield* control
              .createDataset({
                datasetName: name,
                description: props.description,
                source: props.source,
                schemaType: props.schemaType,
                kmsKeyArn: props.kmsKeyArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            dataset =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.datasetId);
          }
          if (dataset === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `dataset '${name}' was neither created nor found`,
            });
          }
          dataset = (yield* waitForSettled(dataset.datasetId)) ?? dataset;
          if (dataset.status === "CREATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `dataset '${name}' failed: ${dataset.failureReason ?? "unknown"}`,
            });
          }

          // 3. SYNC — the description, from OBSERVED state.
          if ((dataset.description ?? undefined) !== props.description) {
            yield* control
              .updateDataset({ datasetId: dataset.datasetId, description: props.description })
              .pipe(retryWhileConflict);
            dataset = (yield* waitForSettled(dataset.datasetId)) ?? dataset;
          }
          yield* syncAgentCoreTags(dataset.datasetArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(dataset.datasetId);
          return toAttributes(dataset);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control.deleteDataset({ datasetId: output.datasetId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.datasetId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (dataset) => dataset === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
