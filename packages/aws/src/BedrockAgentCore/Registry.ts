import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  redact,
  retryWhileConflict,
  unredact,
} from "./internal.ts";

export interface RegistryProps {
  /**
   * Name of the registry. If omitted, a deterministic physical name is
   * generated. Changing it replaces the registry.
   */
  name?: string;
  /**
   * A description of the registry.
   */
  description?: string;
  /**
   * How a caller that reads the registry is authorized. Changing it
   * replaces the registry.
   * @default "AWS_IAM"
   */
  authorizerType?: control.RegistryAuthorizerType;
  /**
   * The JWT authorizer, when `authorizerType` is `CUSTOM_JWT`. Changing it
   * replaces the registry.
   */
  authorizerConfiguration?: control.AuthorizerConfiguration;
  /**
   * Whether a record submitted for approval is approved at once.
   * @default false
   */
  autoApproval?: boolean;
}

export interface Registry extends Resource<
  "AWS.BedrockAgentCore.Registry",
  RegistryProps,
  {
    /**
     * The unique identifier of the registry.
     */
    registryId: string;
    /**
     * The ARN of the registry.
     */
    registryArn: string;
    /**
     * Name of the registry.
     */
    name: string;
    /**
     * Current status of the registry (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  RegistryLookup
> {}

/**
 * Props for {@link Registry.lookup}: find a registry this stack doesn't
 * manage, in the ambient account and region.
 */
export interface RegistryLookup {
  /** The id of the existing registry. */
  registryId: string;
}

/**
 * An Amazon Bedrock AgentCore agent registry: a catalog where an
 * organization lists the MCP servers, agents and skills its agents may
 * find and use.
 *
 * A registry holds records (`AWS.BedrockAgentCore.RegistryRecord`). A
 * record is visible to readers once it is approved; with `autoApproval`, a
 * record submitted for approval is approved at once.
 *
 * ### Declaring a registry
 * **Example:** A registry that approves what is submitted
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const catalog = yield* AWS.BedrockAgentCore.Registry("Catalog", {
 *   description: "Tools our agents may use.",
 *   autoApproval: true,
 * });
 * ```
 *
 * @resource
 */
export const Registry = Resource<Registry>("AWS.BedrockAgentCore.Registry");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

const idOf = (arn: string) => arn.slice(arn.lastIndexOf("/") + 1);

export const RegistryProvider = () =>
  Provider.effect(
    Registry,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<RegistryProps, "name">) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (registryId: string) {
        return yield* control
          .getRegistry({ registryId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listRegistries.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.registries ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined ? undefined : yield* getOrUndefined(summary.registryId);
      });

      const waitForSettled = Effect.fn(function* (registryId: string) {
        return yield* getOrUndefined(registryId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (registry) => registry === undefined || !TRANSIENT.has(registry.status),
            times: 60,
          }),
        );
      });

      const toAttributes = (registry: control.GetRegistryResponse) => ({
        registryId: registry.registryId,
        registryArn: registry.registryArn,
        name: registry.name,
        status: registry.status as string,
      });

      return {
        stables: ["registryId", "registryArn", "name"],

        list: () =>
          control.listRegistries.pages({}).pipe(
            Stream.runCollect,
            Effect.map((pages) =>
              Array.from(pages)
                .flatMap((page) => page.registries ?? [])
                .filter((each) => each.status !== "DELETING")
                .map((each) => ({
                  registryId: each.registryId,
                  registryArn: each.registryArn,
                  name: each.name,
                  status: each.status as string,
                })),
            ),
          ),

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            (news.authorizerType ?? "AWS_IAM") !== (olds.authorizerType ?? "AWS_IAM") ||
            JSON.stringify(news.authorizerConfiguration ?? null) !==
              JSON.stringify(olds.authorizerConfiguration ?? null)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ registryId }) {
          const registry = yield* getOrUndefined(registryId);
          return registry === undefined || registry.status === "DELETING"
            ? undefined
            : toAttributes(registry);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const registry = output?.registryId
            ? yield* getOrUndefined(output.registryId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          return registry === undefined || registry.status === "DELETING"
            ? undefined
            : toAttributes(registry);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const autoApproval = props.autoApproval ?? false;

          // 1. OBSERVE
          let registry = output?.registryId ? yield* getOrUndefined(output.registryId) : undefined;
          if (registry === undefined) registry = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (registry === undefined) {
            const created = yield* control
              .createRegistry({
                name,
                description: redact(props.description),
                authorizerType: props.authorizerType ?? "AWS_IAM",
                authorizerConfiguration: props.authorizerConfiguration,
                approvalConfiguration: { autoApproval },
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            registry =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(idOf(created.registryArn));
          }
          if (registry === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `registry '${name}' was neither created nor found`,
            });
          }
          registry = (yield* waitForSettled(registry.registryId)) ?? registry;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (unredact(registry.description) ?? undefined) !== props.description ||
            (registry.approvalConfiguration?.autoApproval ?? false) !== autoApproval;
          if (drifted && registry.status === "READY") {
            yield* control
              .updateRegistry({
                registryId: registry.registryId,
                description: { optionalValue: redact(props.description) },
                approvalConfiguration: { optionalValue: { autoApproval } },
              })
              .pipe(retryWhileConflict);
            registry = (yield* waitForSettled(registry.registryId)) ?? registry;
          }
          if (registry.status !== "READY") {
            return yield* new AgentCoreProvisioningFailed({
              message: `registry '${name}' is ${registry.status}: ${registry.statusReason ?? "unknown"}`,
            });
          }

          // 4. RETURN fresh attributes.
          yield* session.note(registry.registryId);
          return toAttributes(registry);
        }),

        delete: Effect.fn(function* ({ output }) {
          // A registry whose records are still being removed is refused for a moment.
          yield* control.deleteRegistry({ registryId: output.registryId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.registryId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (registry) => registry === undefined,
              times: 60,
            }),
          );
        }),
      };
    }),
  );
