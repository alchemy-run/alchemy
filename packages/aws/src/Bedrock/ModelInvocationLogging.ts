import * as bedrock from "@distilled.cloud/aws/bedrock";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import type { Providers } from "../Providers.ts";

export interface ModelInvocationLoggingProps {
  /**
   * Deliver invocation logs to an S3 bucket. The bucket policy must let
   * `bedrock.amazonaws.com` call `s3:PutObject` on it.
   */
  s3Config?: bedrock.S3Config;
  /**
   * Deliver invocation logs to a CloudWatch Logs log group, written with
   * `roleArn`. Bodies over 100 KB go to `largeDataDeliveryS3Config`.
   */
  cloudWatchConfig?: bedrock.CloudWatchConfig;
  /**
   * Log text inputs and outputs.
   * @default true
   */
  textDataDeliveryEnabled?: boolean;
  /**
   * Log image inputs and outputs.
   * @default true
   */
  imageDataDeliveryEnabled?: boolean;
  /**
   * Log embeddings.
   * @default true
   */
  embeddingDataDeliveryEnabled?: boolean;
  /**
   * Log video inputs and outputs.
   * @default true
   */
  videoDataDeliveryEnabled?: boolean;
  /**
   * Log audio inputs and outputs.
   * @default true
   */
  audioDataDeliveryEnabled?: boolean;
}

export interface ModelInvocationLoggingAttributes {
  /** The S3 destination, as observed. */
  s3Config: bedrock.S3Config | undefined;
  /** The CloudWatch Logs destination, as observed. */
  cloudWatchConfig: bedrock.CloudWatchConfig | undefined;
  /** Whether text is logged. */
  textDataDeliveryEnabled: boolean;
  /** Whether images are logged. */
  imageDataDeliveryEnabled: boolean;
  /** Whether embeddings are logged. */
  embeddingDataDeliveryEnabled: boolean;
  /** Whether video is logged. */
  videoDataDeliveryEnabled: boolean;
  /** Whether audio is logged. */
  audioDataDeliveryEnabled: boolean;
}

export interface ModelInvocationLogging extends Resource<
  "AWS.Bedrock.ModelInvocationLogging",
  ModelInvocationLoggingProps,
  ModelInvocationLoggingAttributes,
  never,
  Providers
> {}

/**
 * Bedrock model invocation logging for the account and Region: every
 * `InvokeModel`/`Converse` call's request and response, delivered to S3,
 * CloudWatch Logs, or both.
 *
 * There is one configuration per account and Region, so declare it once.
 * It can't be tagged, so a configuration that already exists is treated as
 * someone else's and taken over only with `--adopt`. Destroying the resource
 * turns logging off.
 *
 * SageMaker model monitors that watch a Bedrock model read these logs, so a
 * `AWS.SageMaker.ModelMonitorConfig` with a `BedrockModel` source needs logging on.
 *
 * ### Logging to S3
 * **Example:** Log every invocation to a bucket
 * ```typescript
 * const { accountId, region } = yield* AWSEnvironment.current;
 * const logs = yield* AWS.S3.Bucket("InvocationLogs", {
 *   policy: [
 *     {
 *       Effect: "Allow",
 *       Principal: { Service: "bedrock.amazonaws.com" },
 *       Action: ["s3:PutObject"],
 *       Resource: ["*"],
 *       Condition: {
 *         StringEquals: { "aws:SourceAccount": accountId },
 *         ArnLike: { "aws:SourceArn": `arn:aws:bedrock:${region}:${accountId}:*` },
 *       },
 *     },
 *   ],
 * });
 *
 * yield* AWS.Bedrock.ModelInvocationLogging("Logging", {
 *   s3Config: { bucketName: logs.bucketName, keyPrefix: "bedrock" },
 * });
 * ```
 *
 * **Example:** Log only text
 * ```typescript
 * yield* AWS.Bedrock.ModelInvocationLogging("Logging", {
 *   s3Config: { bucketName: logs.bucketName },
 *   imageDataDeliveryEnabled: false,
 *   embeddingDataDeliveryEnabled: false,
 *   videoDataDeliveryEnabled: false,
 *   audioDataDeliveryEnabled: false,
 * });
 * ```
 *
 * ### Logging to CloudWatch Logs
 * **Example:** Log to a log group
 * ```typescript
 * yield* AWS.Bedrock.ModelInvocationLogging("Logging", {
 *   cloudWatchConfig: {
 *     logGroupName: logGroup.logGroupName,
 *     roleArn: loggingRole.roleArn,
 *   },
 * });
 * ```
 *
 * @resource
 */
export const ModelInvocationLogging = Resource<ModelInvocationLogging>(
  "AWS.Bedrock.ModelInvocationLogging",
);

const desiredConfig = (props: ModelInvocationLoggingProps): bedrock.LoggingConfig => ({
  s3Config: props.s3Config,
  cloudWatchConfig: props.cloudWatchConfig,
  textDataDeliveryEnabled: props.textDataDeliveryEnabled ?? true,
  imageDataDeliveryEnabled: props.imageDataDeliveryEnabled ?? true,
  embeddingDataDeliveryEnabled: props.embeddingDataDeliveryEnabled ?? true,
  videoDataDeliveryEnabled: props.videoDataDeliveryEnabled ?? true,
  audioDataDeliveryEnabled: props.audioDataDeliveryEnabled ?? true,
});

const toAttributes = (config: bedrock.LoggingConfig): ModelInvocationLoggingAttributes => ({
  s3Config: config.s3Config,
  cloudWatchConfig: config.cloudWatchConfig,
  textDataDeliveryEnabled: config.textDataDeliveryEnabled ?? false,
  imageDataDeliveryEnabled: config.imageDataDeliveryEnabled ?? false,
  embeddingDataDeliveryEnabled: config.embeddingDataDeliveryEnabled ?? false,
  videoDataDeliveryEnabled: config.videoDataDeliveryEnabled ?? false,
  audioDataDeliveryEnabled: config.audioDataDeliveryEnabled ?? false,
});

/** Compare with absent members dropped, so `undefined` and missing agree. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, member]) => member !== undefined)
            .sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );

/**
 * Bedrock checks it can write with the delivery role when the configuration
 * is put; a role created moments earlier fails that check until IAM
 * propagates. Explicitly typed so `Effect.retry`'s return type stays out of
 * declaration emit.
 */
const retryWhileRolePropagates = <A, E extends { _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) =>
      e._tag === "ValidationException" &&
      "message" in e &&
      typeof e.message === "string" &&
      e.message.includes("Failed to validate permissions"),
    schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
  });

export const ModelInvocationLoggingProvider = () =>
  Provider.effect(
    ModelInvocationLogging,
    Effect.gen(function* () {
      // An account without logging returns no `loggingConfig`.
      const observe = bedrock
        .getModelInvocationLoggingConfiguration({})
        .pipe(Effect.map((response) => response.loggingConfig));

      return {
        stables: [],

        read: Effect.fn(function* ({ olds, output }) {
          const observed = yield* observe;
          if (observed === undefined) return undefined;
          const attrs = toAttributes(observed);
          // Not taggable: without a record of our own, it is someone else's.
          return output !== undefined || olds !== undefined ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ news }) {
          const desired = desiredConfig(news);
          // Observe, then put the whole configuration only when it differs.
          const observed = yield* observe;
          if (
            observed === undefined ||
            canonical(toAttributes(observed)) !== canonical(toAttributes(desired))
          ) {
            yield* retryWhileRolePropagates(
              bedrock.putModelInvocationLoggingConfiguration({ loggingConfig: desired }),
            );
          }
          return toAttributes((yield* observe) ?? desired);
        }),

        // Deleting is idempotent: it succeeds when logging is already off.
        delete: Effect.fn(function* () {
          yield* bedrock.deleteModelInvocationLoggingConfiguration({});
        }),

        // One per account and Region; read is how it is found.
        list: () => Effect.succeed([]),
      };
    }),
  );
