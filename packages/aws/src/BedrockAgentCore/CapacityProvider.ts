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
  redact,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface CapacityProviderProps {
  /**
   * Name of the capacity provider. If omitted, a deterministic physical
   * name is generated. Changing it replaces the capacity provider.
   */
  name?: string;
  /**
   * A description of the capacity provider.
   */
  description?: string;
  /**
   * The role the service manages the instances with:
   * `{ capacityProviderOperatorRoleArn }`. It needs EC2, EC2 Auto
   * Scaling and EventBridge: the service keeps the instances in an Auto
   * Scaling group and follows their lifecycle events.
   * Changing it replaces the capacity provider.
   */
  permissionsConfiguration: control.PermissionsConfiguration;
  /**
   * The instances runtimes run on, passed through to the AgentCore API
   * unchanged: `{ ec2Configuration }`. Changing it replaces the capacity
   * provider.
   */
  computeConfiguration: control.ComputeConfiguration;
  /**
   * Tags to apply to the capacity provider.
   */
  tags?: Record<string, string>;
}

export interface CapacityProvider extends Resource<
  "AWS.BedrockAgentCore.CapacityProvider",
  CapacityProviderProps,
  {
    /**
     * The unique identifier of the capacity provider.
     */
    capacityProviderId: string;
    /**
     * The ARN of the capacity provider, which a runtime names to run on it.
     */
    capacityProviderArn: string;
    /**
     * Name of the capacity provider.
     */
    name: string;
    /**
     * Current status of the capacity provider (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  CapacityProviderLookup
> {}

/**
 * Props for {@link CapacityProvider.lookup}: find a capacity provider this
 * stack doesn't manage, in the ambient account and region.
 */
export interface CapacityProviderLookup {
  /** The id of the existing capacity provider. */
  capacityProviderId: string;
}

/**
 * A capacity provider of Amazon Bedrock AgentCore: EC2 instances in your
 * account that agent runtimes run on, in place of the service's own
 * capacity.
 *
 * ### Declaring a capacity provider
 * **Example:** Instances the service manages with a role of yours
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const capacity = yield* AWS.BedrockAgentCore.CapacityProvider("Capacity", {
 *   permissionsConfiguration: { capacityProviderOperatorRoleArn: operator.roleArn },
 *   computeConfiguration,
 * });
 * ```
 *
 * @resource
 */
export const CapacityProvider = Resource<CapacityProvider>("AWS.BedrockAgentCore.CapacityProvider");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const CapacityProviderProvider = () =>
  Provider.effect(
    CapacityProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<CapacityProviderProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (capacityProviderId: string) {
        return yield* control
          .getCapacityProvider({ capacityProviderId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listCapacityProviders.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.capacityProviders ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(summary.capacityProviderId);
      });

      const waitForSettled = Effect.fn(function* (capacityProviderId: string) {
        return yield* getOrUndefined(capacityProviderId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (provider) => provider === undefined || !TRANSIENT.has(provider.status),
            times: 60,
          }),
        );
      });

      /** Delete a capacity provider and wait until it is gone. */
      const remove = Effect.fn(function* (capacityProviderId: string) {
        // A capacity provider a runtime still runs on is refused for a moment.
        yield* control.deleteCapacityProvider({ capacityProviderId }).pipe(
          retryWhileConflict,
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
        yield* getOrUndefined(capacityProviderId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (provider) => provider === undefined,
            times: 60,
          }),
        );
      });

      const toAttributes = (provider: control.GetCapacityProviderOutput) => ({
        capacityProviderId: provider.capacityProviderId,
        capacityProviderArn: provider.capacityProviderArn,
        name: provider.name,
        status: provider.status as string,
      });

      return {
        stables: ["capacityProviderId", "capacityProviderArn", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            JSON.stringify(news.permissionsConfiguration) !==
              JSON.stringify(olds.permissionsConfiguration) ||
            JSON.stringify(news.computeConfiguration) !== JSON.stringify(olds.computeConfiguration)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ capacityProviderId }) {
          const provider = yield* getOrUndefined(capacityProviderId);
          return provider === undefined || provider.status === "DELETING"
            ? undefined
            : toAttributes(provider);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const provider = output?.capacityProviderId
            ? yield* getOrUndefined(output.capacityProviderId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (provider === undefined || provider.status === "DELETING") return undefined;
          const attrs = toAttributes(provider);
          const tags = yield* readAgentCoreTags(provider.capacityProviderArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let provider = output?.capacityProviderId
            ? yield* getOrUndefined(output.capacityProviderId)
            : undefined;
          if (provider === undefined) provider = yield* findByName(name);
          // One that failed to create holds its name and runs nothing: it
          // is made again from what is declared now.
          if (provider?.status === "CREATE_FAILED") {
            yield* remove(provider.capacityProviderId);
            provider = undefined;
          }

          // 2. ENSURE — a role made in the same deploy is not assumable at
          // once, and a name taken a moment ago is a race.
          if (provider === undefined) {
            const created = yield* control
              .createCapacityProvider({
                name,
                description: redact(props.description),
                permissionsConfiguration: props.permissionsConfiguration,
                computeConfiguration: props.computeConfiguration,
                tags: desiredTags,
              })
              .pipe(
                retryWhileValidation,
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            provider =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.capacityProviderId);
          }
          if (provider === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `capacity provider '${name}' was neither created nor found`,
            });
          }
          provider = (yield* waitForSettled(provider.capacityProviderId)) ?? provider;
          if (provider.status === "CREATE_FAILED") {
            // Nothing is left behind for the next deploy to trip over.
            yield* remove(provider.capacityProviderId);
            return yield* new AgentCoreProvisioningFailed({
              message: `capacity provider '${name}' could not be created: ${provider.statusReason ?? "unknown"}`,
            });
          }

          // 3. SYNC — the description, from OBSERVED state.
          if (
            (unredact(provider.description) ?? undefined) !== props.description &&
            provider.status === "READY"
          ) {
            yield* control
              .updateCapacityProvider({
                capacityProviderId: provider.capacityProviderId,
                description: { optionalValue: redact(props.description) },
              })
              .pipe(retryWhileConflict);
            provider = (yield* waitForSettled(provider.capacityProviderId)) ?? provider;
          }
          if (provider.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `capacity provider '${name}' is ${provider.status}: ${provider.statusReason ?? "unknown"}`,
            });
          }
          yield* syncAgentCoreTags(provider.capacityProviderArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(provider.capacityProviderId);
          return toAttributes(provider);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* remove(output.capacityProviderId);
        }),
      };
    }),
  );
