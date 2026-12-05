import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  readAgentCoreTags,
  retryWhileConflict,
  syncAgentCoreTags,
} from "./internal.ts";

export interface WorkloadIdentityProps {
  /**
   * Name of the workload identity. Must match `[A-Za-z0-9_.-]{3,255}`. If
   * omitted, a deterministic physical name is generated. Changing it
   * replaces the identity.
   */
  name?: string;
  /**
   * Where an OAuth2 authorization server may send a person back to, for
   * credential providers that ask one to sign in.
   */
  allowedResourceOauth2ReturnUrls?: string[];
  /**
   * Tags to apply to the workload identity.
   */
  tags?: Record<string, string>;
}

export interface WorkloadIdentity extends Resource<
  "AWS.BedrockAgentCore.WorkloadIdentity",
  WorkloadIdentityProps,
  {
    /**
     * Name of the workload identity.
     */
    name: string;
    /**
     * The ARN of the workload identity.
     */
    workloadIdentityArn: string;
  },
  never,
  undefined,
  WorkloadIdentityLookup
> {}

/**
 * Props for {@link WorkloadIdentity.lookup}: find a workload identity this
 * stack doesn't manage, in the ambient account and region.
 */
export interface WorkloadIdentityLookup {
  /** The name of the existing workload identity. */
  name: string;
}

/**
 * A workload identity of Amazon Bedrock AgentCore Identity: the name a
 * program asks for the credentials AgentCore Identity keeps.
 *
 * A host that may act as the identity gets a short-lived workload token,
 * and exchanges it for one credential provider's key or token. Which hosts
 * may, and for which providers, is IAM policy: the `GetResourceApiKey`
 * binding grants both to the one host that binds it.
 *
 * ### Declaring an identity
 * **Example:** An identity for one service
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const tickets = yield* AWS.BedrockAgentCore.WorkloadIdentity("Tickets");
 * ```
 *
 * @resource
 */
export const WorkloadIdentity = Resource<WorkloadIdentity>("AWS.BedrockAgentCore.WorkloadIdentity");

export const WorkloadIdentityProvider = () =>
  Provider.effect(
    WorkloadIdentity,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<WorkloadIdentityProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (name: string) {
        return yield* control
          .getWorkloadIdentity({ name })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const toAttributes = (found: control.GetWorkloadIdentityResponse) => ({
        name: found.name,
        workloadIdentityArn: found.workloadIdentityArn,
      });

      const same = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string> | undefined) =>
        JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

      return {
        stables: ["name", "workloadIdentityArn"],

        list: () =>
          control.listWorkloadIdentities.pages({}).pipe(
            Stream.runCollect,
            Effect.map((pages) =>
              Array.from(pages)
                .flatMap((page) => page.workloadIdentities ?? [])
                .map((each) => ({
                  name: each.name,
                  workloadIdentityArn: each.workloadIdentityArn,
                })),
            ),
          ),

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (news.name !== undefined && news.name !== name) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ name }) {
          const found = yield* getOrUndefined(name);
          return found === undefined ? undefined : toAttributes(found);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const found = yield* getOrUndefined(output?.name ?? (yield* createName(id, olds ?? {})));
          if (found === undefined) return undefined;
          const attrs = toAttributes(found);
          const tags = yield* readAgentCoreTags(found.workloadIdentityArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let found = yield* getOrUndefined(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (found === undefined) {
            yield* control
              .createWorkloadIdentity({
                name,
                allowedResourceOauth2ReturnUrls: props.allowedResourceOauth2ReturnUrls,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            found = yield* getOrUndefined(name);
          }
          if (found === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `workload identity '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — the return URLs, from OBSERVED state.
          if (!same(found.allowedResourceOauth2ReturnUrls, props.allowedResourceOauth2ReturnUrls)) {
            yield* control
              .updateWorkloadIdentity({
                name,
                allowedResourceOauth2ReturnUrls: props.allowedResourceOauth2ReturnUrls ?? [],
              })
              .pipe(retryWhileConflict);
          }
          yield* syncAgentCoreTags(found.workloadIdentityArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(found.workloadIdentityArn);
          return toAttributes(found);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteWorkloadIdentity({ name: output.name })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        }),
      };
    }),
  );
