import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  retryWhileConflict,
} from "./internal.ts";

export interface HarnessEndpointProps {
  /**
   * The id of the harness the endpoint belongs to. Changing it
   * replaces the endpoint.
   */
  harnessId: string;
  /**
   * Name of the endpoint. If omitted, a
   * deterministic physical name is generated. Changing it replaces the
   * endpoint.
   */
  name?: string;
  /**
   * The version of the harness the endpoint serves. Each change to a
   * harness publishes a new version; an endpoint stays on its version
   * until this is changed.
   * @default the harness's latest version when the endpoint is created
   */
  targetVersion?: string;
  /**
   * A description of the endpoint.
   */
  description?: string;
}

export interface HarnessEndpoint extends Resource<
  "AWS.BedrockAgentCore.HarnessEndpoint",
  HarnessEndpointProps,
  {
    /**
     * The ARN of the endpoint.
     */
    harnessEndpointArn: string;
    /**
     * The id of the harness the endpoint belongs to.
     */
    harnessId: string;
    /**
     * Name of the endpoint.
     */
    name: string;
    /**
     * The version of the harness the endpoint serves.
     */
    liveVersion: string | undefined;
    /**
     * Current status of the endpoint (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  HarnessEndpointLookup
> {}

/**
 * Props for {@link HarnessEndpoint.lookup}: find an endpoint this stack
 * doesn't manage, in the ambient account and region.
 */
export interface HarnessEndpointLookup {
  /** The id of the harness the existing endpoint belongs to. */
  harnessId: string;
  /** The name of the existing endpoint. */
  name: string;
}

/**
 * A named endpoint of an Amazon Bedrock AgentCore harness: a version of the
 * harness that callers reach by name.
 *
 * An endpoint stays on the version it names, so changing a harness's
 * prompt or tools does not move its callers until you say so.
 *
 * ### Pinning a version
 * **Example:** A production endpoint on one version
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const prod = yield* AWS.BedrockAgentCore.HarnessEndpoint("Prod", {
 *   harnessId: harness.harnessId,
 *   targetVersion: "2",
 * });
 * ```
 *
 * @resource
 */
export const HarnessEndpoint = Resource<HarnessEndpoint>("AWS.BedrockAgentCore.HarnessEndpoint");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const HarnessEndpointProvider = () =>
  Provider.effect(
    HarnessEndpoint,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<HarnessEndpointProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (harnessId: string, endpointName: string) {
        return yield* control.getHarnessEndpoint({ harnessId, endpointName }).pipe(
          Effect.map((found) => found.endpoint),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
      });

      const waitForSettled = Effect.fn(function* (harnessId: string, endpointName: string) {
        return yield* getOrUndefined(harnessId, endpointName).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (endpoint) => endpoint === undefined || !TRANSIENT.has(endpoint.status),
            // An endpoint takes minutes to come up.
            times: 200,
          }),
        );
      });

      const toAttributes = (harnessId: string, endpoint: control.HarnessEndpoint) => ({
        harnessEndpointArn: endpoint.arn,
        harnessId,
        name: endpoint.endpointName,
        liveVersion: endpoint.liveVersion,
        status: endpoint.status as string,
      });

      return {
        stables: ["harnessEndpointArn", "harnessId", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.harnessId !== (output?.harnessId ?? olds.harnessId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ harnessId, name }) {
          const endpoint = yield* getOrUndefined(harnessId, name);
          return endpoint === undefined || endpoint.status === "DELETING"
            ? undefined
            : toAttributes(harnessId, endpoint);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const harnessId = output?.harnessId ?? olds?.harnessId;
          if (harnessId === undefined) return undefined;
          const endpoint = yield* getOrUndefined(
            harnessId,
            output?.name ?? (yield* createName(id, olds ?? {})),
          );
          return endpoint === undefined || endpoint.status === "DELETING"
            ? undefined
            : toAttributes(harnessId, endpoint);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const harnessId = props.harnessId;

          // 1. OBSERVE
          let endpoint = yield* getOrUndefined(harnessId, name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (endpoint === undefined) {
            yield* control
              .createHarnessEndpoint({
                harnessId,
                endpointName: name,
                targetVersion: props.targetVersion,
                description: props.description,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
          }
          endpoint = yield* waitForSettled(harnessId, name);
          if (endpoint === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `harness endpoint '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const version = endpoint.targetVersion ?? endpoint.liveVersion;
          const drifted =
            (endpoint.description ?? undefined) !== props.description ||
            (props.targetVersion !== undefined && version !== props.targetVersion);
          if (drifted && endpoint.status === "READY") {
            yield* control
              .updateHarnessEndpoint({
                harnessId,
                endpointName: name,
                targetVersion: props.targetVersion ?? version,
                description: props.description,
              })
              .pipe(retryWhileConflict);
            endpoint = (yield* waitForSettled(harnessId, name)) ?? endpoint;
          }
          if (endpoint.status !== "READY") {
            return yield* new AgentCoreProvisioningFailed({
              message: `harness endpoint '${name}' is ${endpoint.status}: ${endpoint.failureReason ?? "unknown"}`,
            });
          }

          // 4. RETURN fresh attributes.
          yield* session.note(name);
          return toAttributes(harnessId, endpoint);
        }),

        delete: Effect.fn(function* ({ output }) {
          // An endpoint still coming up cannot be deleted: wait for it first.
          yield* waitForSettled(output.harnessId, output.name);
          yield* control
            .deleteHarnessEndpoint({
              harnessId: output.harnessId,
              endpointName: output.name,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          // The harness cannot be deleted while an endpoint of it remains, and
          // an endpoint takes minutes to go.
          yield* getOrUndefined(output.harnessId, output.name).pipe(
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
