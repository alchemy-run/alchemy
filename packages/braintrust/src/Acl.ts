import * as Acls from "@distilled.cloud/braintrust/acls";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export class AclPaginationError extends Data.TaggedError("AclPaginationError")<{
  readonly message: string;
}> {}

export type AclProps = Acls.CreateAclRequest;
export type AclAttrs = Acls.Acl;

export type Acl = Resource<"Braintrust.Acl", AclProps, AclAttrs, never, Providers>;

/**
 * A Braintrust Access Control List (ACL) entry — grants a permission or
 * {@link Role} to a user or {@link Group} on a specific Braintrust object
 * (organization, project, experiment, dataset, prompt, function, etc.).
 *
 * ACL entries are immutable; changing any property replaces the ACL.
 *
 * @see https://www.braintrust.dev/docs/api-reference/acls/create-acl
 *
 * ### Creating an Acl
 * ```typescript
 * const acl = yield* Braintrust.Acl("ProjectReaderAcl", {
 *   object_type: "project",
 *   object_id: project.id,
 *   group_id: group.id,
 *   role_id: role.id,
 * });
 * ```
 *
 * @resource
 * @product AccessControl
 */
export const Acl = Resource<Acl>("Braintrust.Acl");

export const AclProvider = () =>
  Provider.effect(
    Acl,
    Effect.gen(function* () {
      const create = yield* Acls.createAcl;
      const get = yield* Acls.getAclByAclId;
      const listOrg = yield* Acls.aclListOrg;
      const del = yield* Acls.deleteAclByAclId;

      return {
        stables: ["id", "object_type", "object_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (
            olds.object_type !== news.object_type ||
            olds.object_id !== news.object_id ||
            olds.user_id !== news.user_id ||
            olds.group_id !== news.group_id ||
            olds.permission !== news.permission ||
            olds.restrict_object_type !== news.restrict_object_type ||
            olds.role_id !== news.role_id
          ) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Effect.gen(function* () {
            const all: AclAttrs[] = [];
            let starting_after: string | undefined = undefined;
            const cursors = new Set<string>();
            while (true) {
              const items: readonly AclAttrs[] = yield* listOrg({ starting_after });
              if (items.length === 0) break;
              all.push(...items);
              const next: string | undefined = items[items.length - 1]?.id;
              if (!next || cursors.has(next))
                return yield* new AclPaginationError({
                  message: "Braintrust ACL pagination did not advance",
                });
              cursors.add(next);
              starting_after = next;
            }
            return all;
          }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ acl_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.object_type && olds.object_id) {
            const existing = yield* Acls.getAcl
              .items({
                object_type: olds.object_type,
                object_id: olds.object_id,
                user_id: olds.user_id ?? undefined,
                group_id: olds.group_id ?? undefined,
              })
              .pipe(
                Stream.filter(
                  (a) =>
                    a.object_type === olds.object_type &&
                    a.object_id === olds.object_id &&
                    (a.user_id ?? undefined) === (olds.user_id ?? undefined) &&
                    (a.group_id ?? undefined) === (olds.group_id ?? undefined) &&
                    (a.permission ?? undefined) === (olds.permission ?? undefined) &&
                    (a.role_id ?? undefined) === (olds.role_id ?? undefined) &&
                    (a.restrict_object_type ?? undefined) ===
                      (olds.restrict_object_type ?? undefined),
                ),
                Stream.runHead,
                Effect.map(Option.getOrUndefined),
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
            ? yield* get({ acl_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed !== undefined) {
            return observed;
          }

          return yield* create(news);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ acl_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
