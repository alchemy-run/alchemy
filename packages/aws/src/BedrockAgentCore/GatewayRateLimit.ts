import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  holds,
  retryWhileConflict,
} from "./internal.ts";

export interface GatewayRateLimitProps {
  /**
   * The id of the gateway the limit belongs to. Changing it replaces the
   * limit.
   */
  gatewayIdentifier: string;
  /**
   * The id of the limit within its gateway. If omitted, a deterministic one
   * is generated. Changing it replaces the limit.
   */
  rateLimitId?: string;
  /**
   * What a request is counted by: `targetName`, `toolName`,
   * `qualifiedModelId`, the caller (`$.context.iam.principal`,
   * `$.context.iam.sourceIdentity`) or a claim of its token
   * (`$.context.jwt.<claim>`). Each entry of `entries` gives a value for
   * every key. Changing them replaces the limit.
   */
  dimensionKeys: string[];
  /**
   * The limits: for one combination of dimension values, how many
   * `requests`, `tokens` or `connections` are let through per period.
   */
  entries: control.LimitEntry[];
  /**
   * A description of the limit.
   */
  description?: string;
}

export interface GatewayRateLimit extends Resource<
  "AWS.BedrockAgentCore.GatewayRateLimit",
  GatewayRateLimitProps,
  {
    /**
     * The id of the limit within its gateway.
     */
    rateLimitId: string;
    /**
     * The id of the gateway the limit belongs to.
     */
    gatewayIdentifier: string;
    /**
     * Current status of the limit (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  GatewayRateLimitLookup
> {}

/**
 * Props for {@link GatewayRateLimit.lookup}: find a rate limit this stack
 * doesn't manage, in the ambient account and region.
 */
export interface GatewayRateLimitLookup {
  /** The id of the gateway the existing limit belongs to. */
  gatewayIdentifier: string;
  /** The id of the existing limit. */
  rateLimitId: string;
}

/**
 * A rate limit of an Amazon Bedrock AgentCore gateway: how much one caller,
 * target or model may use it in a period.
 *
 * The gateway counts each request under the dimensions the limit names and
 * refuses what goes over, before the request reaches a target.
 *
 * ### Limiting requests
 * **Example:** Ten requests a second to one target
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const limit = yield* AWS.BedrockAgentCore.GatewayRateLimit("PerTarget", {
 *   gatewayIdentifier: gateway.gatewayId,
 *   dimensionKeys: ["targetName"],
 *   entries: [
 *     {
 *       dimensions: { targetName: target.name },
 *       requests: [{ rate: 10, period: "second" }],
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const GatewayRateLimit = Resource<GatewayRateLimit>("AWS.BedrockAgentCore.GatewayRateLimit");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const GatewayRateLimitProvider = () =>
  Provider.effect(
    GatewayRateLimit,
    Effect.gen(function* () {
      const createId = Effect.fn(function* (
        id: string,
        props: Pick<GatewayRateLimitProps, "rateLimitId">,
      ) {
        return props.rateLimitId ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (gatewayIdentifier: string, rateLimitId: string) {
        return yield* control
          .getGatewayRateLimit({ gatewayIdentifier, rateLimitId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const waitForSettled = Effect.fn(function* (gatewayIdentifier: string, rateLimitId: string) {
        return yield* getOrUndefined(gatewayIdentifier, rateLimitId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (limit) => limit === undefined || !TRANSIENT.has(limit.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (limit: control.GatewayRateLimitDetail) => ({
        rateLimitId: limit.rateLimitId,
        gatewayIdentifier: limit.gatewayIdentifier,
        status: limit.status as string,
      });

      return {
        stables: ["rateLimitId", "gatewayIdentifier"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const rateLimitId = output?.rateLimitId ?? (yield* createId(id, olds));
          if (
            (news.rateLimitId !== undefined && news.rateLimitId !== rateLimitId) ||
            news.gatewayIdentifier !== (output?.gatewayIdentifier ?? olds.gatewayIdentifier) ||
            JSON.stringify(news.dimensionKeys) !== JSON.stringify(olds.dimensionKeys)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ gatewayIdentifier, rateLimitId }) {
          const limit = yield* getOrUndefined(gatewayIdentifier, rateLimitId);
          return limit === undefined || limit.status === "DELETING"
            ? undefined
            : toAttributes(limit);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const gatewayIdentifier = output?.gatewayIdentifier ?? olds?.gatewayIdentifier;
          if (gatewayIdentifier === undefined) return undefined;
          const limit = yield* getOrUndefined(
            gatewayIdentifier,
            output?.rateLimitId ?? (yield* createId(id, olds ?? {})),
          );
          return limit === undefined || limit.status === "DELETING"
            ? undefined
            : toAttributes(limit);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const rateLimitId = output?.rateLimitId ?? (yield* createId(id, props));
          const gatewayIdentifier = props.gatewayIdentifier;

          // 1. OBSERVE
          let limit = yield* getOrUndefined(gatewayIdentifier, rateLimitId);

          // 2. ENSURE — an id taken a moment ago is a race.
          if (limit === undefined) {
            yield* control
              .createGatewayRateLimit({
                gatewayIdentifier,
                rateLimitId,
                description: props.description,
                dimensionKeys: props.dimensionKeys,
                entries: props.entries,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
          }
          limit = yield* waitForSettled(gatewayIdentifier, rateLimitId);
          if (limit === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `gateway rate limit '${rateLimitId}' was neither created nor found`,
            });
          }

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (limit.description ?? undefined) !== props.description ||
            limit.entries.length !== props.entries.length ||
            !holds(limit.entries, props.entries);
          if (drifted) {
            yield* control
              .updateGatewayRateLimit({
                gatewayIdentifier,
                rateLimitId,
                description: props.description,
                entries: props.entries,
              })
              .pipe(retryWhileConflict);
            limit = (yield* waitForSettled(gatewayIdentifier, rateLimitId)) ?? limit;
          }

          // 4. RETURN fresh attributes.
          yield* session.note(rateLimitId);
          return toAttributes(limit);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteGatewayRateLimit({
              gatewayIdentifier: output.gatewayIdentifier,
              rateLimitId: output.rateLimitId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The gateway cannot be deleted while a limit of it remains.
          yield* getOrUndefined(output.gatewayIdentifier, output.rateLimitId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (limit) => limit === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
