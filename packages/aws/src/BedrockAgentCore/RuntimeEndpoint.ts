import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  redact,
  retryWhileConflict,
  unredact,
} from "./internal.ts";

export interface RuntimeEndpointProps {
  /**
   * The id of the agent runtime the endpoint belongs to. Changing it
   * replaces the endpoint.
   */
  agentRuntimeId: string;
  /**
   * Name of the endpoint, which callers pass as `qualifier`. If omitted, a
   * deterministic physical name is generated. Changing it replaces the
   * endpoint.
   */
  name?: string;
  /**
   * The version of the runtime the endpoint serves. Each deploy that
   * changes a runtime publishes a new version; an endpoint stays on its
   * version until this is changed.
   * @default the runtime's latest version when the endpoint is created
   */
  agentRuntimeVersion?: string;
  /**
   * A description of the endpoint.
   */
  description?: string;
}

export interface RuntimeEndpoint extends Resource<
  "AWS.BedrockAgentCore.RuntimeEndpoint",
  RuntimeEndpointProps,
  {
    /**
     * The ARN of the endpoint.
     */
    agentRuntimeEndpointArn: string;
    /**
     * The id of the agent runtime the endpoint belongs to.
     */
    agentRuntimeId: string;
    /**
     * Name of the endpoint.
     */
    name: string;
    /**
     * The version of the runtime the endpoint serves.
     */
    liveVersion: string | undefined;
    /**
     * Current status of the endpoint (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  RuntimeEndpointLookup
> {}

/**
 * Props for {@link RuntimeEndpoint.lookup}: find an endpoint this stack
 * doesn't manage, in the ambient account and region.
 */
export interface RuntimeEndpointLookup {
  /** The id of the agent runtime the existing endpoint belongs to. */
  agentRuntimeId: string;
  /** The name of the existing endpoint. */
  name: string;
}

/**
 * A named endpoint of an Amazon Bedrock AgentCore Runtime: a version of the
 * runtime that callers reach by name.
 *
 * Every runtime has a `DEFAULT` endpoint that follows its latest version.
 * An endpoint of your own stays on the version it names, so a deploy does
 * not move callers until you say so.
 *
 * ### Pinning a version
 * **Example:** A production endpoint on one version
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const prod = yield* AWS.BedrockAgentCore.RuntimeEndpoint("Prod", {
 *   agentRuntimeId: runtime.agentRuntimeId,
 *   agentRuntimeVersion: "3",
 * });
 * ```
 *
 * @resource
 */
export const RuntimeEndpoint = Resource<RuntimeEndpoint>("AWS.BedrockAgentCore.RuntimeEndpoint");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const RuntimeEndpointProvider = () =>
  Provider.effect(
    RuntimeEndpoint,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<RuntimeEndpointProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (agentRuntimeId: string, endpointName: string) {
        return yield* control
          .getAgentRuntimeEndpoint({ agentRuntimeId, endpointName: redact(endpointName) })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const waitForSettled = Effect.fn(function* (agentRuntimeId: string, endpointName: string) {
        return yield* getOrUndefined(agentRuntimeId, endpointName).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (endpoint) => endpoint === undefined || !TRANSIENT.has(endpoint.status),
            // An endpoint takes minutes to come up.
            times: 200,
          }),
        );
      });

      const toAttributes = (
        agentRuntimeId: string,
        endpoint: control.GetAgentRuntimeEndpointResponse,
      ) => ({
        agentRuntimeEndpointArn: endpoint.agentRuntimeEndpointArn,
        agentRuntimeId,
        name: unredact(endpoint.name)!,
        liveVersion: endpoint.liveVersion,
        status: endpoint.status as string,
      });

      return {
        stables: ["agentRuntimeEndpointArn", "agentRuntimeId", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.agentRuntimeId !== (output?.agentRuntimeId ?? olds.agentRuntimeId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ agentRuntimeId, name }) {
          const endpoint = yield* getOrUndefined(agentRuntimeId, name);
          return endpoint === undefined || endpoint.status === "DELETING"
            ? undefined
            : toAttributes(agentRuntimeId, endpoint);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const agentRuntimeId = output?.agentRuntimeId ?? olds?.agentRuntimeId;
          if (agentRuntimeId === undefined) return undefined;
          const endpoint = yield* getOrUndefined(
            agentRuntimeId,
            output?.name ?? (yield* createName(id, olds ?? {})),
          );
          return endpoint === undefined || endpoint.status === "DELETING"
            ? undefined
            : toAttributes(agentRuntimeId, endpoint);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const agentRuntimeId = props.agentRuntimeId;

          // 1. OBSERVE
          let endpoint = yield* getOrUndefined(agentRuntimeId, name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (endpoint === undefined) {
            yield* control
              .createAgentRuntimeEndpoint({
                agentRuntimeId,
                name: redact(name),
                agentRuntimeVersion: props.agentRuntimeVersion,
                description: props.description,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
          }
          endpoint = yield* waitForSettled(agentRuntimeId, name);
          if (endpoint === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `runtime endpoint '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const version = endpoint.targetVersion ?? endpoint.liveVersion;
          const drifted =
            (endpoint.description ?? undefined) !== props.description ||
            (props.agentRuntimeVersion !== undefined && version !== props.agentRuntimeVersion);
          if (drifted && endpoint.status === "READY") {
            yield* control
              .updateAgentRuntimeEndpoint({
                agentRuntimeId,
                endpointName: redact(name),
                agentRuntimeVersion: props.agentRuntimeVersion ?? version,
                description: props.description,
              })
              .pipe(retryWhileConflict);
            endpoint = (yield* waitForSettled(agentRuntimeId, name)) ?? endpoint;
          }
          if (endpoint.status !== "READY") {
            return yield* new AgentCoreProvisioningFailed({
              message: `runtime endpoint '${name}' is ${endpoint.status}: ${endpoint.failureReason ?? "unknown"}`,
            });
          }

          // 4. RETURN fresh attributes.
          yield* session.note(name);
          return toAttributes(agentRuntimeId, endpoint);
        }),

        delete: Effect.fn(function* ({ output }) {
          // An endpoint still coming up cannot be deleted: wait for it first.
          yield* waitForSettled(output.agentRuntimeId, output.name);
          yield* control
            .deleteAgentRuntimeEndpoint({
              agentRuntimeId: output.agentRuntimeId,
              endpointName: redact(output.name),
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The runtime cannot be deleted while an endpoint of it remains, and
          // an endpoint takes minutes to go.
          yield* getOrUndefined(output.agentRuntimeId, output.name).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (endpoint) => endpoint === undefined,
              times: 120,
            }),
          );
        }),
      };
    }),
  );
