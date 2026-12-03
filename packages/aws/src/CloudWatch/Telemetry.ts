import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { layerOtlp, type OtlpSignalOptions } from "alchemy/Telemetry";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as AWSBindings from "../AWSBindings.ts";
import { AWSEnvironment } from "../Environment.ts";
import type { PolicyStatement } from "../IAM/Policy.ts";
import type { LogStream } from "../Logs/LogStream.ts";
import { TransactionSearch } from "../XRay/TransactionSearch.ts";

/**
 * A resource passed to the layer: the module-scope declaration (an Effect
 * that resolves to the instance) or an already-yielded instance.
 */
type ResourceInput<T> = T | Effect.Effect<T, never, any>;

export interface TelemetryProps {
  /**
   * Export traces to CloudWatch (`xray.<region>.amazonaws.com/v1/traces`).
   * CloudWatch accepts them only while the account sends X-Ray spans to
   * CloudWatch Logs (Transaction Search), which {@link transactionSearch}
   * turns on.
   * @default false
   */
  traces?: boolean | undefined;
  /**
   * With {@link traces}, turn on Transaction Search for the account if it is
   * off, and leave it on when the stack is destroyed: it is one setting
   * for the whole account, and other stacks may be exporting traces too.
   * Every X-Ray span in the account is then stored in CloudWatch Logs and
   * billed as log ingestion. The first switch takes about seven minutes,
   * and CloudWatch refuses traces until it's done.
   *
   * Pass `false` when the account manages it elsewhere, or declares
   * `AWS.XRay.TransactionSearch` to restore it on destroy.
   * @default true
   */
  transactionSearch?: boolean | undefined;
  /**
   * Export metrics to CloudWatch (`monitoring.<region>.amazonaws.com/v1/metrics`),
   * where they are queried with PromQL, by CloudWatch Omni SLOs among others.
   * @default false
   */
  metrics?: boolean | undefined;
  /**
   * The log stream to export logs into
   * (`logs.<region>.amazonaws.com/v1/logs`). CloudWatch doesn't create
   * streams for OTLP logs, so declare it alongside its log group.
   */
  logs?: ResourceInput<LogStream> | undefined;
  /**
   * The exported `service.name`.
   * @default the deployed Function/Worker's physical name
   */
  serviceName?: string | undefined;
}

/**
 * The name the SigV4 signer is registered under. Every
 * `AWS.CloudWatch.Telemetry` layer on a host signs with the host's own
 * credentials, so they share it.
 */
const SIGNER = "aws-sigv4";

/**
 * Logical id of the Transaction Search the layer turns on, and the name of
 * the logs policy it shares across every stack in the account.
 */
const TRANSACTION_SEARCH_ID = "AlchemyTransactionSearch";

const instance = <T>(resource: ResourceInput<T>): Effect.Effect<T> =>
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- a declaration's requirements are met by the deploying host; Telemetry stays Layer<never>
  Effect.isEffect(resource) ? (resource as Effect.Effect<T>) : Effect.succeed(resource);

/** `https://<service>.<region>.amazonaws.com/v1/<signal>` in the stack's region. */
const endpoint = (service: string, signal: string) =>
  Output.fromEffect(
    Effect.map(
      AWSEnvironment.current,
      ({ region }) => `https://${service}.${region}.amazonaws.com/v1/${signal}`,
    ),
  ) as Output.Output<string>;

/**
 * Export a Function/Worker's traces, metrics and logs to CloudWatch over
 * OTLP, with every request SigV4-signed by the host's own AWS identity.
 * No ingest token is created or stored.
 *
 * A binding layer over `Alchemy.Telemetry.layerOtlp`: building it grants
 * the host `xray:PutTraceSegments`, `cloudwatch:PutMetricData` and
 * `logs:PutLogEvents` on the log stream, for the signals it exports. A host
 * that runs as an IAM role (Lambda, ECS, EC2) signs as that role; any other
 * host (a Cloudflare Worker, a Fly App) assumes the Role Alchemy creates
 * for it. It composes with the other telemetry layers, so the same spans
 * can also go to Axiom or any OTLP collector.
 *
 * ### Exporting from a Lambda Function
 * **Example:** Metrics and logs to CloudWatch
 * ```typescript
 * const group = yield* AWS.Logs.LogGroup("AppLogs", {});
 * const stream = yield* AWS.Logs.LogStream("AppLogsOtel", {
 *   logGroupName: group.logGroupName,
 * });
 *
 * export default AWS.Lambda.Function(
 *   "Checkout",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* Metric.update(requests, 1);
 *         yield* Effect.logInfo("checkout complete");
 *         return HttpServerResponse.text("ok");
 *       }),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(
 *         AWS.Lambda.FunctionBinding,
 *         AWS.CloudWatch.Telemetry({ metrics: true, logs: stream }),
 *       ),
 *     ),
 *   ),
 * );
 * ```
 *
 * ### Exporting traces
 * **Example:** Traces too; Transaction Search is turned on for the account
 * ```typescript
 * Effect.provide(
 *   AWS.CloudWatch.Telemetry({ traces: true, metrics: true, logs: stream }),
 * )
 * ```
 *
 * **Example:** The account's Transaction Search is managed elsewhere
 * ```typescript
 * Effect.provide(
 *   AWS.CloudWatch.Telemetry({ traces: true, transactionSearch: false }),
 * )
 * ```
 *
 * ### Exporting from a Cloudflare Worker
 * **Example:** A Worker sends its metrics to CloudWatch
 * ```typescript
 * Effect.provide(
 *   Layer.mergeAll(
 *     Cloudflare.R2.ReadWriteBucketBinding,
 *     AWS.CloudWatch.Telemetry({ metrics: true }),
 *   ),
 * )
 * ```
 *
 * @binding
 */
export const Telemetry = (props: TelemetryProps): Layer.Layer<never> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const bind = yield* AWSBindings.Bind;
      // Resolved once while the layer builds: the host's own credentials,
      // or the Role Alchemy created for a host that isn't an AWS identity.
      const credentials = yield* AWSBindings.withCredentials(Credentials.Credentials);
      const stream = props.logs && (yield* instance(props.logs));

      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const policyStatements: Input<PolicyStatement>[] = [];
        if (props.traces) {
          // The OTLP traces endpoint authorizes as PutTraceSegments.
          policyStatements.push({
            Effect: "Allow",
            Action: ["xray:PutTraceSegments", "xray:PutSpans", "xray:PutSpansForIndexing"],
            Resource: ["*"],
          });
        }
        if (props.metrics) {
          // PutMetricData has no resource-level permissions.
          policyStatements.push({
            Effect: "Allow",
            Action: ["cloudwatch:PutMetricData"],
            Resource: ["*"],
          });
        }
        if (stream !== undefined) {
          policyStatements.push({
            Effect: "Allow",
            Action: ["logs:PutLogEvents"],
            Resource: [
              Output.all(stream.logGroupName, stream.logStreamName).pipe(
                Output.mapEffect(([group, name]) =>
                  Effect.map(
                    AWSEnvironment.current,
                    ({ partition, region, accountId }) =>
                      `arn:${partition}:logs:${region}:${accountId}:log-group:${group}:log-stream:${name}`,
                  ),
                ),
              ),
            ],
          });
        }
        if (props.traces && props.transactionSearch !== false) {
          // One instance per stack (the logical id is fixed), and one logs
          // policy per account (so is its name). Retained: destroying this
          // stack must not turn traces off for the account's other stacks.
          const Search = yield* TransactionSearch;
          yield* Search(TRANSACTION_SEARCH_ID, { policyName: TRANSACTION_SEARCH_ID }).pipe(
            RemovalPolicy.retain(),
          );
        }
        if (policyStatements.length > 0) {
          yield* (
            stream === undefined
              ? bind`AWS.CloudWatch.Telemetry()`
              : bind`AWS.CloudWatch.Telemetry(${stream})`
          )({ policyStatements });
        }
      }

      const signal = (service: string, path: string): OtlpSignalOptions => ({
        url: endpoint(service, path),
      });

      return layerOtlp({
        serviceName: props.serviceName,
        traces: props.traces ? signal("xray", "traces") : undefined,
        metrics: props.metrics ? signal("monitoring", "metrics") : undefined,
        logs:
          stream === undefined
            ? undefined
            : {
                url: endpoint("logs", "logs"),
                headers: {
                  "x-aws-log-group": stream.logGroupName,
                  "x-aws-log-stream": stream.logStreamName,
                },
              },
        signer: {
          name: SIGNER,
          sign: Effect.fn(function* (request) {
            // Read per request: a role's session credentials rotate.
            const { accessKeyId, secretAccessKey, sessionToken } = yield* credentials;
            // The exporter sends bytes (JSON text or protobuf); the signer
            // hashes them for the payload signature.
            const body = request.body._tag === "Uint8Array" ? request.body.body : undefined;
            const signed = yield* SigV4.sign(
              SigV4.guessScope({
                method: request.method,
                url: request.url,
                headers: request.headers,
                body,
                accessKeyId: Redacted.value(accessKeyId),
                secretAccessKey,
                sessionToken,
              }),
            );
            return HttpClientRequest.setHeaders(request, signed.headers);
          }),
        },
      });
    }),
  ) as Layer.Layer<never>;
