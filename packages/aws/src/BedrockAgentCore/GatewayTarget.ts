import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createGatewayName,
  holds,
  redact,
  retryWhileConflict,
  retryWhileValidation,
  unredact,
} from "./internal.ts";

export interface GatewayTargetProps {
  /**
   * The id of the gateway the target belongs to. Changing it replaces the
   * target.
   */
  gatewayId: string;
  /**
   * Name of the target. It is the prefix of every tool the target gives:
   * a caller sees `<name>___<tool>`. Must match `([0-9a-zA-Z][-]?){1,100}`.
   * If omitted, a deterministic physical name is generated. Changing it
   * replaces the target.
   */
  name?: string;
  /**
   * A description of the target.
   */
  description?: string;
  /**
   * What the gateway reaches, passed through to the AgentCore API
   * unchanged: `{ mcp: { lambda } }` for a Lambda Function with a tool
   * schema, `{ mcp: { openApiSchema } }` or `{ mcp: { smithyModel } }` for
   * an API, `{ mcp: { mcpServer } }` for an MCP server, `{ http: … }` for a
   * runtime or an HTTP passthrough.
   */
  targetConfiguration: control.TargetConfiguration;
  /**
   * How the gateway authenticates to the target. `GATEWAY_IAM_ROLE` signs
   * with the gateway's own role; `API_KEY` and `OAUTH` read a credential the
   * gateway keeps in AgentCore Identity, so the caller never holds it.
   *
   * @default [{ credentialProviderType: "GATEWAY_IAM_ROLE" }]
   */
  credentialProviderConfigurations?: control.CredentialProviderConfiguration[];
}

export interface GatewayTarget extends Resource<
  "AWS.BedrockAgentCore.GatewayTarget",
  GatewayTargetProps,
  {
    /**
     * The unique identifier of the target.
     */
    targetId: string;
    /**
     * The id of the gateway the target belongs to.
     */
    gatewayId: string;
    /**
     * The ARN of the gateway the target belongs to.
     */
    gatewayArn: string;
    /**
     * Name of the target, and the prefix of its tools' names.
     */
    name: string;
    /**
     * Current status of the target (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  GatewayTargetLookup
> {}

/**
 * Props for {@link GatewayTarget.lookup}: find a target this stack doesn't
 * manage, in the ambient account and region.
 */
export interface GatewayTargetLookup {
  /** The id of the gateway the existing target belongs to. */
  gatewayId: string;
  /** The id of the existing target. */
  targetId: string;
}

/**
 * A target of an Amazon Bedrock AgentCore Gateway: one thing the gateway
 * reaches for its callers, offered to them as MCP tools named
 * `<target>___<tool>`.
 *
 * The gateway makes the call. A target that needs a credential names one
 * the gateway keeps in AgentCore Identity, so an agent that calls the
 * gateway with its own role never sees it. Claude Managed Agents for Amazon
 * Bedrock reaches MCP servers only through a gateway's targets.
 *
 * ### Lambda Functions as tools
 * **Example:** A Function with a tool schema
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const target = yield* AWS.BedrockAgentCore.GatewayTarget("Tickets", {
 *   gatewayId: gateway.gatewayId,
 *   targetConfiguration: {
 *     mcp: {
 *       lambda: {
 *         lambdaArn: tickets.functionArn,
 *         toolSchema: {
 *           inlinePayload: [
 *             {
 *               name: Redacted.make("search_tickets"),
 *               description: Redacted.make("Search support tickets by text."),
 *               inputSchema: {
 *                 type: "object",
 *                 properties: { query: { type: "string" } },
 *                 required: ["query"],
 *               },
 *             },
 *           ],
 *         },
 *       },
 *     },
 *   },
 * });
 * ```
 *
 * The gateway invokes the Function as its own role, which must allow
 * `lambda:InvokeFunction` on it.
 *
 * ### MCP servers
 * **Example:** A remote MCP server, with a key the gateway keeps
 * ```typescript
 * const target = yield* AWS.BedrockAgentCore.GatewayTarget("Linear", {
 *   gatewayId: gateway.gatewayId,
 *   targetConfiguration: { mcp: { mcpServer: { endpoint: "https://mcp.linear.app/mcp" } } },
 *   credentialProviderConfigurations: [
 *     {
 *       credentialProviderType: "API_KEY",
 *       credentialProvider: {
 *         apiKeyCredentialProvider: {
 *           providerArn: linearKey.credentialProviderArn,
 *           credentialLocation: "HEADER",
 *           credentialParameterName: "Authorization",
 *           credentialPrefix: "Bearer",
 *         },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const GatewayTarget = Resource<GatewayTarget>("AWS.BedrockAgentCore.GatewayTarget");

/** Statuses indicating an in-flight transition to wait out. */
const TARGET_TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING", "SYNCHRONIZING"]);

/** Statuses a target does not leave by itself. */
const TARGET_FAILED = new Set(["FAILED", "UPDATE_UNSUCCESSFUL", "SYNCHRONIZE_UNSUCCESSFUL"]);

export const GatewayTargetProvider = () =>
  Provider.effect(
    GatewayTarget,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<GatewayTargetProps, "name">) {
        return props.name ?? (yield* createGatewayName(id));
      });

      const getOrUndefined = Effect.fn(function* (gatewayIdentifier: string, targetId: string) {
        return yield* control
          .getGatewayTarget({ gatewayIdentifier, targetId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (gatewayIdentifier: string, name: string) {
        const pages = yield* control.listGatewayTargets.pages({ gatewayIdentifier }).pipe(
          Stream.runCollect,
          // A gateway that is gone has no targets.
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
        );
        const summary = Array.from(pages)
          .flatMap((page) => page.items ?? [])
          .find((each) => unredact(each.name) === name);
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(gatewayIdentifier, summary.targetId);
      });

      const waitForSettled = Effect.fn(function* (gatewayId: string, targetId: string) {
        return yield* getOrUndefined(gatewayId, targetId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (target) => target === undefined || !TARGET_TRANSIENT.has(target.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (gatewayId: string, target: control.GetGatewayTargetResponse) => ({
        targetId: target.targetId,
        gatewayId,
        gatewayArn: target.gatewayArn,
        name: unredact(target.name) ?? "",
        status: target.status as string,
      });

      const credentials = (props: GatewayTargetProps): control.CredentialProviderConfiguration[] =>
        props.credentialProviderConfigurations ?? [{ credentialProviderType: "GATEWAY_IAM_ROLE" }];

      return {
        stables: ["targetId", "gatewayId", "gatewayArn", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.gatewayId !== (output?.gatewayId ?? olds.gatewayId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ gatewayId, targetId }) {
          const target = yield* getOrUndefined(gatewayId, targetId);
          if (target === undefined || target.status === "DELETING") return undefined;
          return toAttributes(gatewayId, target);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const gatewayId = output?.gatewayId ?? olds?.gatewayId;
          if (gatewayId === undefined) return undefined;
          const target = output?.targetId
            ? yield* getOrUndefined(gatewayId, output.targetId)
            : yield* findByName(gatewayId, yield* createName(id, olds ?? {}));
          if (target === undefined || target.status === "DELETING") return undefined;
          return toAttributes(gatewayId, target);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const gatewayId = props.gatewayId;

          // 1. OBSERVE
          let target = output?.targetId
            ? yield* getOrUndefined(gatewayId, output.targetId)
            : undefined;
          if (target === undefined) target = yield* findByName(gatewayId, name);

          // 2. ENSURE — a gateway role granted a moment ago is not yet
          // visible to the service, and a name taken a moment ago is a race.
          if (target === undefined) {
            const created = yield* control
              .createGatewayTarget({
                gatewayIdentifier: gatewayId,
                name: redact(name),
                description: redact(props.description),
                targetConfiguration: props.targetConfiguration,
                credentialProviderConfigurations: credentials(props),
              })
              .pipe(
                retryWhileValidation,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            target =
              created === undefined
                ? yield* findByName(gatewayId, name)
                : yield* getOrUndefined(gatewayId, created.targetId);
          }
          if (target === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `gateway target '${name}' was neither created nor found`,
            });
          }
          target = (yield* waitForSettled(gatewayId, target.targetId)) ?? target;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (unredact(target.description) ?? undefined) !== props.description ||
            !holds(target.targetConfiguration, props.targetConfiguration) ||
            !holds(target.credentialProviderConfigurations ?? [], credentials(props));
          if (drifted) {
            yield* control
              .updateGatewayTarget({
                gatewayIdentifier: gatewayId,
                targetId: target.targetId,
                name: redact(name),
                description: redact(props.description),
                targetConfiguration: props.targetConfiguration,
                credentialProviderConfigurations: credentials(props),
              })
              .pipe(retryWhileConflict);
            target = (yield* waitForSettled(gatewayId, target.targetId)) ?? target;
          }
          if (TARGET_FAILED.has(target.status)) {
            return yield* new AgentCoreProvisioningFailed({
              message: `gateway target '${name}' is ${target.status}: ${(target.statusReasons ?? []).join("; ")}`,
            });
          }

          // 4. RETURN fresh attributes.
          yield* session.note(target.targetId);
          return toAttributes(gatewayId, target);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteGatewayTarget({
              gatewayIdentifier: output.gatewayId,
              targetId: output.targetId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The gateway cannot be deleted while a target of it remains.
          yield* getOrUndefined(output.gatewayId, output.targetId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (target) => target === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
