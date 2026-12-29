import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { AgentCoreProvisioningFailed, holds, retryWhileConflict } from "./internal.ts";

export interface GatewayRuleProps {
  /**
   * The id of the gateway the rule belongs to. Changing it replaces the
   * rule.
   */
  gatewayIdentifier: string;
  /**
   * Where the rule stands among the gateway's rules: a lower number is
   * tried first. Each rule of a gateway has a priority of its own.
   */
  priority: number;
  /**
   * What a request must match for the rule to apply, passed through to the
   * AgentCore API unchanged: who calls (`matchPrincipals`), what path
   * (`matchPaths`), which model (`matchModels`). Without any, the rule
   * applies to every request.
   */
  conditions?: control.Condition[];
  /**
   * What the gateway does with a matching request: send it to a target
   * (`routeToTarget`, to one or split by weight), or apply a configuration
   * bundle (`configurationBundle`).
   */
  actions: control.Action[];
  /**
   * A description of the rule.
   */
  description?: string;
}

export interface GatewayRule extends Resource<
  "AWS.BedrockAgentCore.GatewayRule",
  GatewayRuleProps,
  {
    /**
     * The unique identifier of the rule.
     */
    ruleId: string;
    /**
     * The id of the gateway the rule belongs to.
     */
    gatewayIdentifier: string;
    /**
     * The ARN of the gateway the rule belongs to.
     */
    gatewayArn: string;
    /**
     * Where the rule stands among the gateway's rules.
     */
    priority: number;
    /**
     * Current status of the rule (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  GatewayRuleLookup
> {}

/**
 * Props for {@link GatewayRule.lookup}: find a rule this stack doesn't
 * manage, in the ambient account and region.
 */
export interface GatewayRuleLookup {
  /** The id of the gateway the existing rule belongs to. */
  gatewayIdentifier: string;
  /** The id of the existing rule. */
  ruleId: string;
}

/**
 * A rule of an Amazon Bedrock AgentCore gateway: which requests go where.
 *
 * A gateway tries its rules in order of priority and applies the first
 * that matches. Use one to send a share of requests to a new version of a
 * target, or the requests of one caller to a target of their own.
 *
 * ### Routing requests
 * A rule routes on a gateway of the `HTTP` protocol, to its HTTP and
 * inference targets. A path condition names a target: `/<target>/*` is
 * every request for it.
 *
 * **Example:** Requests for one target go to its next version
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 * import * as Output from "alchemy/Output";
 * import * as Redacted from "effect/Redacted";
 *
 * const gateway = yield* AWS.BedrockAgentCore.Gateway("Api", {
 *   roleArn: role.roleArn,
 *   protocolType: "HTTP",
 * });
 *
 * const rule = yield* AWS.BedrockAgentCore.GatewayRule("Next", {
 *   gatewayIdentifier: gateway.gatewayId,
 *   priority: 10,
 *   conditions: [{ matchPaths: { anyOf: [Output.interpolate`/${stable.name}/*`] } }],
 *   actions: [{ routeToTarget: { staticRoute: { targetName: Output.map(next.name, Redacted.make) } } }],
 * });
 * ```
 *
 * @resource
 */
export const GatewayRule = Resource<GatewayRule>("AWS.BedrockAgentCore.GatewayRule");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const GatewayRuleProvider = () =>
  Provider.effect(
    GatewayRule,
    Effect.gen(function* () {
      const getOrUndefined = Effect.fn(function* (gatewayIdentifier: string, ruleId: string) {
        return yield* control
          .getGatewayRule({ gatewayIdentifier, ruleId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      /** A rule has no name: among a gateway's rules, its priority says which it is. */
      const findByPriority = Effect.fn(function* (gatewayIdentifier: string, priority: number) {
        const pages = yield* control.listGatewayRules.pages({ gatewayIdentifier }).pipe(
          Stream.runCollect,
          // A gateway that is gone has no rules.
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
        );
        return Array.from(pages)
          .flatMap((page) => page.gatewayRules ?? [])
          .find((each) => each.priority === priority && each.status !== "DELETING");
      });

      const waitForSettled = Effect.fn(function* (gatewayIdentifier: string, ruleId: string) {
        return yield* getOrUndefined(gatewayIdentifier, ruleId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (rule) => rule === undefined || !TRANSIENT.has(rule.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (gatewayIdentifier: string, rule: control.GatewayRuleDetail) => ({
        ruleId: rule.ruleId,
        gatewayIdentifier,
        gatewayArn: rule.gatewayArn,
        priority: rule.priority,
        status: rule.status as string,
      });

      return {
        stables: ["ruleId", "gatewayIdentifier", "gatewayArn"],

        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news)) return;
          if (news.gatewayIdentifier !== (output?.gatewayIdentifier ?? olds.gatewayIdentifier)) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ gatewayIdentifier, ruleId }) {
          const rule = yield* getOrUndefined(gatewayIdentifier, ruleId);
          return rule === undefined || rule.status === "DELETING"
            ? undefined
            : toAttributes(gatewayIdentifier, rule);
        }),

        read: Effect.fn(function* ({ olds, output }) {
          const gatewayIdentifier = output?.gatewayIdentifier ?? olds?.gatewayIdentifier;
          if (gatewayIdentifier === undefined) return undefined;
          const rule = output?.ruleId
            ? yield* getOrUndefined(gatewayIdentifier, output.ruleId)
            : olds === undefined
              ? undefined
              : yield* findByPriority(gatewayIdentifier, olds.priority);
          return rule === undefined || rule.status === "DELETING"
            ? undefined
            : toAttributes(gatewayIdentifier, rule);
        }),

        reconcile: Effect.fn(function* ({ news: props, output, session }) {
          const gatewayIdentifier = props.gatewayIdentifier;

          // 1. OBSERVE
          let rule: control.GatewayRuleDetail | undefined = output?.ruleId
            ? yield* getOrUndefined(gatewayIdentifier, output.ruleId)
            : undefined;
          if (rule === undefined && output === undefined) {
            rule = yield* findByPriority(gatewayIdentifier, props.priority);
          }

          // 2. ENSURE — a priority taken a moment ago is a race.
          if (rule === undefined) {
            const created = yield* control
              .createGatewayRule({
                gatewayIdentifier,
                priority: props.priority,
                conditions: props.conditions,
                actions: props.actions,
                description: props.description,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            rule = created ?? (yield* findByPriority(gatewayIdentifier, props.priority));
          }
          if (rule === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `gateway rule at priority ${props.priority} was neither created nor found`,
            });
          }
          rule = (yield* waitForSettled(gatewayIdentifier, rule.ruleId)) ?? rule;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            rule.priority !== props.priority ||
            (rule.conditions ?? []).length !== (props.conditions ?? []).length ||
            !holds(rule.conditions ?? [], props.conditions ?? []) ||
            !holds(rule.actions, props.actions) ||
            (rule.description ?? undefined) !== props.description;
          if (drifted) {
            yield* control
              .updateGatewayRule({
                gatewayIdentifier,
                ruleId: rule.ruleId,
                priority: props.priority,
                conditions: props.conditions ?? [],
                actions: props.actions,
                description: props.description,
              })
              .pipe(retryWhileConflict);
            rule = (yield* waitForSettled(gatewayIdentifier, rule.ruleId)) ?? rule;
          }

          // 4. RETURN fresh attributes.
          yield* session.note(rule.ruleId);
          return toAttributes(gatewayIdentifier, rule);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteGatewayRule({
              gatewayIdentifier: output.gatewayIdentifier,
              ruleId: output.ruleId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The gateway cannot be deleted while a rule of it remains.
          yield* getOrUndefined(output.gatewayIdentifier, output.ruleId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (rule) => rule === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
