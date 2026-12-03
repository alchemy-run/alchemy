import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as xray from "@distilled.cloud/aws/xray";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { AWSEnvironment } from "../Environment.ts";
import type { Providers } from "../Providers.ts";

export interface TransactionSearchProps {
  /**
   * Percentage of ingested spans X-Ray indexes as trace summaries, from 0 to
   * 100. 1% is free. Every span stays searchable in CloudWatch Logs whatever
   * the percentage. Left as it is when omitted.
   */
  indexingPercentage?: number;
  /**
   * Name of the CloudWatch Logs resource policy that lets X-Ray write spans.
   * Stacks that share one name share one policy, so turning Transaction
   * Search on from many stacks never piles up policies (a region allows 10).
   * @default a generated physical name
   */
  policyName?: string;
}

/** The account's settings before this resource managed them. */
export interface TransactionSearchCapture {
  destination: string;
  indexingPercentage: number | undefined;
}

export interface TransactionSearch extends Resource<
  "AWS.XRay.TransactionSearch",
  TransactionSearchProps,
  {
    /**
     * Where X-Ray sends spans: `CloudWatchLogs` while this resource exists.
     */
    destination: string;
    /**
     * `PENDING` for several minutes after the destination changes, then
     * `ACTIVE`.
     */
    status: string;
    /**
     * Name of the CloudWatch Logs resource policy that lets X-Ray write spans
     * to the `aws/spans` log group.
     */
    policyName: string;
    /**
     * The indexing percentage this resource set, if it set one.
     */
    indexingPercentage: number | undefined;
    /**
     * The settings captured before this resource changed them, restored when
     * it is destroyed.
     */
    captured: TransactionSearchCapture;
  },
  never,
  Providers
> {}

/**
 * Transaction Search: the account's X-Ray spans, from X-Ray SDKs and from
 * the OTLP traces endpoint, are ingested into CloudWatch Logs (`aws/spans`)
 * and searchable there. CloudWatch accepts OTLP traces
 * (`xray.<region>.amazonaws.com/v1/traces`) only while it is on.
 *
 * It is an account- and region-wide setting, so declare it once per
 * account. A change stays `PENDING` for about seven minutes, and CloudWatch
 * refuses OTLP traces until it is `ACTIVE`; a change made while the last
 * one is still `PENDING` waits for it. Creating it captures the current destination and indexing
 * percentage, and destroying it restores them.
 *
 * `AWS.CloudWatch.Telemetry({ traces: true })` turns it on for you and
 * never turns it off; declare it yourself to restore the account on
 * destroy or to set the indexing percentage.
 *
 * ### Enabling Transaction Search
 * **Example:** Send spans to CloudWatch Logs
 * ```typescript
 * yield* AWS.XRay.TransactionSearch("TransactionSearch");
 * ```
 *
 * **Example:** Index 5% of spans as trace summaries
 * ```typescript
 * yield* AWS.XRay.TransactionSearch("TransactionSearch", {
 *   indexingPercentage: 5,
 * });
 * ```
 *
 * ### Exporting OTLP traces
 * **Example:** A Lambda sends its spans to CloudWatch
 * ```typescript
 * yield* AWS.XRay.TransactionSearch("TransactionSearch");
 *
 * // in the Function's init
 * Effect.provide(AWS.CloudWatch.Telemetry({ traces: true }))
 * ```
 *
 * @resource
 */
export const TransactionSearch = Resource<TransactionSearch>("AWS.XRay.TransactionSearch");

/** The indexing rule X-Ray applies to every span. */
const DEFAULT_RULE = "Default";

export const TransactionSearchProvider = () =>
  Provider.effect(
    TransactionSearch,
    Effect.gen(function* () {
      const createPolicyName = (id: string) => createPhysicalName({ id, maxLength: 255 });

      const observeDestination = xray.getTraceSegmentDestination({});

      const observeIndexingPercentage = xray
        .getIndexingRules({})
        .pipe(
          Effect.map(
            (result) =>
              result.IndexingRules?.find((rule) => rule.Name === DEFAULT_RULE)?.Rule?.Probabilistic
                ?.DesiredSamplingPercentage,
          ),
        );

      const setIndexingPercentage = (percentage: number) =>
        xray.updateIndexingRule({
          Name: DEFAULT_RULE,
          Rule: { Probabilistic: { DesiredSamplingPercentage: percentage } },
        });

      // X-Ray refuses a change while the previous one is still PENDING,
      // which lasts about seven minutes, so a destroy right after a create
      // waits it out.
      const setDestination = (Destination: "XRay" | "CloudWatchLogs") =>
        xray.updateTraceSegmentDestination({ Destination }).pipe(
          Effect.retry({
            while: (error) => error._tag === "TraceSegmentDestinationPending",
            schedule: Schedule.spaced("15 seconds"),
            times: 40,
          }),
        );

      // Lets X-Ray write spans into the log groups Transaction Search uses.
      const policyDocument = Effect.gen(function* () {
        const { accountId, region, partition } = yield* AWSEnvironment.current;
        return JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Sid: "TransactionSearchXRayAccess",
              Effect: "Allow",
              Principal: { Service: "xray.amazonaws.com" },
              Action: "logs:PutLogEvents",
              Resource: [
                `arn:${partition}:logs:${region}:${accountId}:log-group:aws/spans:*`,
                `arn:${partition}:logs:${region}:${accountId}:log-group:/aws/application-signals/data:*`,
              ],
              Condition: {
                ArnLike: { "aws:SourceArn": `arn:${partition}:xray:${region}:${accountId}:*` },
                StringEquals: { "aws:SourceAccount": accountId },
              },
            },
          ],
        });
      });

      return TransactionSearch.Provider.of({
        stables: ["captured"],
        // Account singleton: listed while Transaction Search is on.
        list: () =>
          Effect.gen(function* () {
            const destination = yield* observeDestination;
            if (destination.Destination !== "CloudWatchLogs") return [];
            const indexingPercentage = yield* observeIndexingPercentage;
            return [
              {
                destination: destination.Destination,
                status: destination.Status ?? "PENDING",
                policyName: "",
                indexingPercentage,
                captured: { destination: destination.Destination, indexingPercentage },
              },
            ];
          }),
        read: Effect.fn(function* ({ id, olds, output }) {
          // An account setting has no owner to check. It exists while spans
          // go to CloudWatch Logs, or while this resource's logs policy does
          // (a create that failed after writing it). Without the settings
          // captured when this resource first ran, Transaction Search was
          // already on, and destroying the resource leaves it on.
          const destination = yield* observeDestination;
          const policyName =
            output?.policyName ?? olds?.policyName ?? (yield* createPolicyName(id));
          const policies = yield* logs.describeResourcePolicies({ limit: 50 });
          const hasPolicy = (policies.resourcePolicies ?? []).some(
            (policy) => policy.policyName === policyName,
          );
          if (destination.Destination !== "CloudWatchLogs" && !hasPolicy) return undefined;
          return {
            destination: destination.Destination ?? "XRay",
            status: destination.Status ?? "PENDING",
            policyName,
            indexingPercentage: output?.indexingPercentage,
            captured: output?.captured ?? {
              destination: destination.Destination ?? "XRay",
              indexingPercentage: yield* observeIndexingPercentage,
            },
          };
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // Props are optional, so `news` is undefined when none are given.
          const policyName =
            news?.policyName ?? output?.policyName ?? (yield* createPolicyName(id));

          // 1. OBSERVE — capture the account's settings the first time.
          const observed = yield* observeDestination;
          const percentage = yield* observeIndexingPercentage;
          const captured = output?.captured ?? {
            destination: observed.Destination ?? "XRay",
            indexingPercentage: percentage,
          };

          // 2. ENSURE — X-Ray may write spans to CloudWatch Logs. The policy
          //    put is an upsert, so it also repairs a drifted document.
          yield* logs.putResourcePolicy({
            policyName,
            policyDocument: yield* policyDocument,
          });
          if (output !== undefined && output.policyName !== policyName) {
            yield* logs
              .deleteResourcePolicy({ policyName: output.policyName })
              .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          }

          // 3. SYNC — the indexing percentage, then the destination last:
          //    once spans go to CloudWatch Logs, nothing else can fail before
          //    the captured settings are recorded for destroy to restore.
          const indexingPercentage = news?.indexingPercentage;
          if (indexingPercentage !== undefined && indexingPercentage !== percentage) {
            yield* setIndexingPercentage(indexingPercentage);
          }
          // The switch is PENDING for several minutes before it is ACTIVE;
          // spans already flow to CloudWatch Logs meanwhile, so it isn't
          // waited for.
          const destination =
            observed.Destination === "CloudWatchLogs"
              ? observed
              : yield* setDestination("CloudWatchLogs");
          if (observed.Destination !== "CloudWatchLogs") {
            yield* session.note("Sending spans to CloudWatch Logs");
          }

          return {
            destination: destination.Destination ?? "CloudWatchLogs",
            status: destination.Status ?? "PENDING",
            policyName,
            indexingPercentage,
            captured,
          };
        }),
        delete: Effect.fn(function* ({ output }) {
          // Restore what was there before; a captured CloudWatchLogs
          // destination means Transaction Search was already on.
          const { captured } = output;
          if (captured.destination !== "CloudWatchLogs") {
            const observed = yield* observeDestination;
            if (observed.Destination === "CloudWatchLogs") {
              yield* setDestination("XRay");
            }
          }
          if (
            output.indexingPercentage !== undefined &&
            captured.indexingPercentage !== undefined
          ) {
            if ((yield* observeIndexingPercentage) !== captured.indexingPercentage) {
              yield* setIndexingPercentage(captured.indexingPercentage);
            }
          }
          yield* logs
            .deleteResourcePolicy({ policyName: output.policyName })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
        }),
      });
    }),
  );
