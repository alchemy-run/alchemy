import * as Api from "@distilled.cloud/depot/registry";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ProviderConflict, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export type RetentionPolicyProps = {
  /** Depot Registry repository path. */
  repository: string;
} & (
  | { /** Keep this many tagged images, from 1 to 1000. */ keepCount: number; keepDays?: never }
  | {
      /** Maximum age of a tagged image in days, from 1 to 30. */ keepDays: number;
      keepCount?: never;
    }
);

export type RetentionPolicy = Resource<
  "Depot.Registry.RetentionPolicy",
  RetentionPolicyProps,
  Api.RetentionPolicy,
  never,
  Providers,
  { repository: string }
>;

/**
 * Controls how Depot Registry retains tagged images in one repository.
 * Destroying the policy restores repository inheritance.
 * Manage each repository's policy from one stack and stage.
 *
 * ### Managing image retention
 * **Example:** Keep tagged images for thirty days
 * ```typescript
 * yield* Depot.Registry.RetentionPolicy("AppImages", {
 *   repository: "app",
 *   keepDays: 30,
 * });
 * ```
 *
 * @resource
 * @product Registry
 */
export const RetentionPolicy = Resource<RetentionPolicy>("Depot.Registry.RetentionPolicy");

export const RetentionPolicyProvider = () =>
  Provider.effect(
    RetentionPolicy,
    Effect.gen(function* () {
      const get = yield* Api.getRetentionPolicy;
      const upsert = yield* Api.upsertRetentionPolicy;
      const remove = yield* Api.deleteRetentionPolicy;
      const find = (props: { repository: string }) =>
        get(props).pipe(
          Effect.map(({ policy }) =>
            policy?.repository === props.repository ? policy : undefined,
          ),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      return {
        stables: ["repository"],
        uniqueKey: (props) =>
          props && "repository" in props && isResolved(props.repository)
            ? props.repository
            : undefined,
        replacementIdentity: { attribute: "repository", prop: "repository" },
        lookup: find,
        diff: Effect.fn(function* ({ olds, news }) {
          if (
            !("repository" in news) ||
            !isResolved(news.repository) ||
            olds.repository !== news.repository
          )
            return { action: "replace", deleteFirst: false } as const;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          const policy = yield* find(olds);
          return policy && policy.repository !== (output ?? previous)?.repository
            ? Unowned(policy)
            : policy;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          if (output && output.repository !== news.repository)
            return yield* new ProviderConflict({ resource: "retention policy" });
          const current = yield* find({ repository: news.repository });
          if (current && !output)
            return yield* new ProviderConflict({ resource: "retention policy" });
          if (
            current?.enabled &&
            current.keepCount === news.keepCount &&
            current.keepDays === news.keepDays
          ) {
            return current;
          }
          const response = yield* upsert({ ...news, enabled: true });
          return yield* requireResource(response.policy, "UpsertRetentionPolicy");
        }),
        delete: ({ output }) =>
          remove({ repository: output.repository }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
