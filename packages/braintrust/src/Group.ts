import * as Groups from "@distilled.cloud/braintrust/groups";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type GroupProps = Groups.CreateGroupRequest;
export type GroupAttrs = Groups.Group;

export type Group = Resource<"Braintrust.Group", GroupProps, GroupAttrs, never, Providers>;

/**
 * A Braintrust RBAC group — collects users and nested groups so permissions
 * can be granted collectively via {@link Acl}.
 *
 * Changing `org_name` replaces the group.
 *
 * @see https://www.braintrust.dev/docs/api-reference/groups/create-group
 *
 * ### Creating a Group
 * ```typescript
 * const group = yield* Braintrust.Group("MLEngineers", {
 *   name: "ML Engineers",
 *   description: "Machine learning engineering team",
 * });
 * ```
 *
 * @resource
 * @product AccessControl
 */
export const Group = Resource<Group>("Braintrust.Group");

export const GroupProvider = () =>
  Provider.effect(
    Group,
    Effect.gen(function* () {
      const create = yield* Groups.createGroup;
      const get = yield* Groups.getGroupByGroupId;
      const update = yield* Groups.updateGroup;
      const del = yield* Groups.deleteGroup;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.org_name !== news.org_name) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Groups.getGroup.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ group_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name) {
            const existing = yield* Groups.getGroup({
              group_name: olds.name,
              org_name: olds.org_name ?? undefined,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((g) => g.name === olds.name)),
              catchNotFound,
            );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ group_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          const currentUsers = new Set(observed.member_users ?? []);
          const desiredUsers = new Set(news.member_users ?? []);
          const addUsers = [...desiredUsers].filter((id) => !currentUsers.has(id));
          const removeUsers = [...currentUsers].filter((id) => !desiredUsers.has(id));

          const currentGroups = new Set(observed.member_groups ?? []);
          const desiredGroups = new Set(news.member_groups ?? []);
          const addGroups = [...desiredGroups].filter((id) => !currentGroups.has(id));
          const removeGroups = [...currentGroups].filter((id) => !desiredGroups.has(id));

          return yield* update({
            group_id: observed.id,
            name: news.name,
            description: news.description,
            add_member_users: addUsers.length > 0 ? addUsers : undefined,
            remove_member_users: removeUsers.length > 0 ? removeUsers : undefined,
            add_member_groups: addGroups.length > 0 ? addGroups : undefined,
            remove_member_groups: removeGroups.length > 0 ? removeGroups : undefined,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ group_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
