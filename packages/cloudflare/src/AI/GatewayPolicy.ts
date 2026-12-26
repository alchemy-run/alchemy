import * as aiGateway from "@distilled.cloud/cloudflare/ai-gateway";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { isResourceOfType, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Providers } from "../Providers.ts";

export type GatewayPolicyAction =
  | { type: "no-limit" }
  | { type: "block"; except?: boolean }
  | {
      type: "limit";
      /** Budget in US dollars. */
      amount: number;
      technique: "named-interval";
      /** UTC calendar interval. */
      period: "hourly" | "daily" | "weekly" | "monthly";
      /** Notify at these percentages of the budget. */
      alerts?: { percentage: number }[];
    }
  | {
      type: "limit";
      amount: number;
      technique: "fixed" | "sliding";
      /** Length of the interval in seconds. */
      window: number;
    };

export interface GatewayPolicyProps {
  /** The AI Gateway that owns the policy. Changing this replaces the policy. */
  gatewayId: string;
  /** Display label. Cloudflare allows duplicate labels. Defaults to a generated name. */
  name?: string;
  /** Actor template. Each resolved value gets a separate budget. */
  actor: string;
  /** CEL expression selecting requests. Defaults to "true". */
  condition?: string;
  /** Models and providers to match. Omit to match all requests. */
  resource?: { models?: string[]; providers?: string[] };
  /** Allow, block, or cap spending for matching requests. */
  action: GatewayPolicyAction;
  /** Whether the gateway enforces this policy. Defaults to true. */
  enabled?: boolean;
}

export interface GatewayPolicyAttributes extends Omit<aiGateway.GetPolicyResponse, "id"> {
  /** Cloudflare account owning this gateway. */
  accountId: string;
  /** Parent gateway ID. */
  gatewayId: string;
  /** Cloudflare-assigned policy ID, stable across edits. */
  policyId: string;
}

export type GatewayPolicy = Resource<
  "Cloudflare.AI.GatewayPolicy",
  GatewayPolicyProps,
  GatewayPolicyAttributes,
  never,
  Providers,
  { gatewayId: string; policyId: string }
>;

/**
 * An access rule or spend cap for a Cloudflare AI Gateway.
 *
 * Once a gateway has an enabled policy, requests that match no policy are denied.
 * Only use metadata for budgets when a trusted backend sets it. Cloudflare
 * records costs after a request finishes, so concurrent requests can exceed a cap.
 *
 * ### Per-team budgets
 * **Example:** Give each team a monthly limit
 * ```typescript
 * const gateway = yield* Cloudflare.AI.Gateway("Gateway", { authentication: true });
 * const budget = yield* Cloudflare.AI.GatewayPolicy("TeamBudget", {
 *   gatewayId: gateway.gatewayId,
 *   actor: "team:{metadata.team_id}",
 *   action: { type: "limit", amount: 100, technique: "named-interval", period: "monthly" },
 * });
 * ```
 *
 * @see https://developers.cloudflare.com/ai-gateway/features/policies/
 * @resource
 * @product AI Gateway
 * @category AI
 */
export const GatewayPolicy = Resource<GatewayPolicy>("Cloudflare.AI.GatewayPolicy");

export const isGatewayPolicy = (value: unknown): value is GatewayPolicy =>
  isResourceOfType(value, "Cloudflare.AI.GatewayPolicy");

type Parent = { accountId: string; gatewayId: string };

const attributes = (
  parent: Parent,
  { id, ...policy }: aiGateway.GetPolicyResponse,
): GatewayPolicyAttributes => ({ ...parent, policyId: id, ...policy });

const get = (parent: Parent, id: string) =>
  aiGateway.getPolicy({ ...parent, id }).pipe(
    Effect.map((policy) => attributes(parent, policy)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

// The SDK returns the unwrapped result array without result_info.
const policies = Effect.fn(function* (parent: Parent) {
  const result: GatewayPolicyAttributes[] = [];
  const perPage = 50;
  for (let page = 1; ; page++) {
    const rows = yield* aiGateway
      .listPolicies({ ...parent, page, perPage })
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed([])));
    for (const row of rows) result.push(attributes(parent, row));
    if (rows.length < perPage) return result;
  }
});

const generatedName = (id: string) => createPhysicalName({ id, lowercase: true });

export const GatewayPolicyProvider = () =>
  Provider.succeed(GatewayPolicy, {
    stables: ["accountId", "gatewayId", "policyId", "createdAt"],
    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return;
      const { accountId } = yield* yield* CloudflareEnvironment;
      const gatewayId = output?.gatewayId ?? olds?.gatewayId;
      if (
        (output && output.accountId !== accountId) ||
        (gatewayId !== undefined && gatewayId !== news.gatewayId)
      ) {
        return { action: "replace" } as const;
      }
    }),
    lookup: Effect.fn(function* ({ gatewayId, policyId }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      return yield* get({ accountId, gatewayId }, policyId);
    }),
    read: Effect.fn(function* ({ id, output, olds }) {
      if (output)
        return yield* get(
          { accountId: output.accountId, gatewayId: output.gatewayId },
          output.policyId,
        );
      // A user-supplied label is not an identity. Only recover a unique generated name.
      if (typeof olds?.gatewayId !== "string" || olds.name !== undefined) return;
      const { accountId } = yield* yield* CloudflareEnvironment;
      const name = yield* generatedName(id);
      const matches = (yield* policies({ accountId, gatewayId: olds.gatewayId })).filter(
        (p) => p.name === name,
      );
      return matches.length === 1 ? matches[0] : undefined;
    }),
    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const parent = { accountId, gatewayId: news.gatewayId };
      const desired = {
        name: news.name ?? (yield* generatedName(id)),
        actor: news.actor,
        action: news.action,
        resource: news.resource ?? {},
        enabled: news.enabled ?? true,
        condition: news.condition ?? "true",
      };
      const observed = output && (yield* get(parent, output.policyId));
      if (!observed) {
        return attributes(parent, yield* aiGateway.createPolicy({ ...parent, ...desired }));
      }
      const { name, actor, action, resource, enabled, condition } = observed;
      if (deepEqual({ name, actor, action, resource, enabled, condition }, desired))
        return observed;
      return attributes(
        parent,
        yield* aiGateway.editPolicy({ ...parent, id: observed.policyId, ...desired }),
      );
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* aiGateway
        .deletePolicy({
          accountId: output.accountId,
          gatewayId: output.gatewayId,
          id: output.policyId,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
    list: Effect.fn(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const gateways = yield* aiGateway.listAiGateways.items({ accountId }).pipe(Stream.runCollect);
      const rows = yield* Effect.forEach(
        gateways,
        (gateway) => policies({ accountId, gatewayId: gateway.id }),
        { concurrency: 10 },
      );
      return rows.flat();
    }),
  });
