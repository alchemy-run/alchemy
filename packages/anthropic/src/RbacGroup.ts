import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { isGeneratedName, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface RbacGroupProps {
  /**
   * The group's name, unique in the organization. If omitted, a unique name
   * is generated from the stack, stage and logical ID. Renaming updates the
   * group in place.
   */
  name?: string;
  /**
   * The ids (`user_…`) of the organization members in the group. Members
   * not listed are removed.
   * @default no members
   */
  members?: string[];
}

export interface RbacGroupAttributes {
  /** The group's id (`rbgrp_…`). */
  rbacGroupId: string;
  /** The group's name. */
  name: string;
  /** The ids of the group's members. */
  members: string[];
  /** When the group was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link RbacGroup.lookup}: find a group this stack doesn't manage. */
export interface RbacGroupLookup {
  /** The group's id (`rbgrp_…`). */
  rbacGroupId: string;
}

export interface RbacGroup extends Resource<
  "Anthropic.RbacGroup",
  RbacGroupProps,
  RbacGroupAttributes,
  never,
  Providers,
  RbacGroupLookup
> {}

/**
 * A group of organization members, for granting access to several people
 * at once: roles and Claude Code managed settings are assigned to a group
 * rather than to each person.
 *
 * Only groups you create here can be changed. A group synced from your
 * identity provider (SCIM) is read-only.
 *
 * Managing groups takes an Admin API key with the RBAC scopes
 * (`adminApiKey` in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`). A
 * key with `api:admin` alone is refused with `MissingScopes`, and an OAuth
 * access token is not accepted at all: the API asks for an API key.
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api
 *
 * ### Creating a Group
 * **Example:** A group with two members
 * ```typescript
 * const platform = yield* Anthropic.RbacGroup("Platform", {
 *   name: "Platform team",
 *   members: ["user_01WCz1FkmYMm4gnmykNKUu3Q", "user_01Dh1XRTQ5THpU1Rm1mUZwmF"],
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const RbacGroup = Resource<RbacGroup>("Anthropic.RbacGroup");

const observeGroup = (rbacGroupId: string) =>
  organizations.getRbacGroup({ rbac_group_id: rbacGroupId }).pipe(
    Effect.map((group): organizations.RbacGroup | undefined => group),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

const findByName = (name: string) =>
  organizations.listRbacGroups.items({}).pipe(
    Stream.filter((group) => group.name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

const memberIds = (rbacGroupId: string) =>
  organizations.listRbacGroupMembers.items({ rbac_group_id: rbacGroupId }).pipe(
    Stream.runCollect,
    Effect.map((members) => Array.from(members).map((member) => member.user_id)),
    asAdmin,
  );

const toAttributes = (group: organizations.RbacGroup, members: string[]): RbacGroupAttributes => ({
  rbacGroupId: group.id,
  name: group.name,
  members: [...members].sort(),
  createdAt: group.created_at,
});

export const RbacGroupProvider = () =>
  Provider.effect(
    RbacGroup,
    Effect.gen(function* () {
      return {
        stables: ["rbacGroupId", "createdAt"],
        lookup: Effect.fn(function* ({ rbacGroupId }) {
          const group = yield* observeGroup(rbacGroupId);
          return group === undefined ? undefined : toAttributes(group, yield* memberIds(group.id));
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const group =
            output !== undefined
              ? yield* observeGroup(output.rbacGroupId)
              : yield* findByName(name);
          if (group === undefined) return undefined;
          const attrs = toAttributes(group, yield* memberIds(group.id));
          // A group has no metadata to stamp: one this stack has no record
          // of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);

          // Observe — the id in state, else the group of this name.
          let group =
            output !== undefined
              ? yield* observeGroup(output.rbacGroupId)
              : yield* findByName(name);

          // Ensure
          if (group === undefined) {
            yield* session.note(`Creating group ${name}...`);
            group = yield* organizations.createRbacGroup({ name }).pipe(asAdmin);
          }

          // Sync — the name, against what the API reports.
          if (group.name !== name) {
            group = yield* organizations
              .updateRbacGroup({ rbac_group_id: group.id, name })
              .pipe(asAdmin);
          }

          // Sync — the members, one call each way.
          const groupId = group.id;
          const observed = new Set(yield* memberIds(groupId));
          const desired = new Set(news.members ?? []);
          yield* Effect.forEach(
            [...desired].filter((user) => !observed.has(user)),
            (user_id) =>
              organizations.addRbacGroupMember({ rbac_group_id: groupId, user_id }).pipe(asAdmin),
          );
          yield* Effect.forEach(
            [...observed].filter((user) => !desired.has(user)),
            (user_id) =>
              organizations.removeRbacGroupMember({ rbac_group_id: groupId, user_id }).pipe(
                Effect.catchTag("NotFound", () => Effect.void),
                asAdmin,
              ),
          );
          return toAttributes(group, [...desired]);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations.deleteRbacGroup({ rbac_group_id: output.rbacGroupId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
            asAdmin,
          );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(organizations.listRbacGroups.items({})).pipe(
            asAdmin,
          );
          const owned = Array.from(all).filter((group) => isGeneratedName(group.name));
          return yield* Effect.forEach(owned, (group) =>
            Effect.map(memberIds(group.id), (members) => toAttributes(group, members)),
          );
        }),
      };
    }),
  );
