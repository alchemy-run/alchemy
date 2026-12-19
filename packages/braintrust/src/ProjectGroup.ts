import * as aclsApi from "@distilled.cloud/braintrust/acls";
import * as groupsApi from "@distilled.cloud/braintrust/groups";
import * as projectGroupsApi from "@distilled.cloud/braintrust/project_groups";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  braintrustName,
  confirmDeleted,
  isGeneratedName,
  unlessDeleted,
} from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface ProjectGroupProps {
  /**
   * Project group name, unique within the organization. If omitted, a
   * unique name is generated from the stack, stage and logical ID. Renaming
   * updates the group in place.
   */
  name?: string;
  /** Textual description of the project group. Removing it clears the description. */
  description?: string;
}

export interface ProjectGroupAttributes {
  /** Unique identifier of the project group. */
  projectGroupId: string;
  /** Project group name. */
  name: string;
  /** Id of the organization the project group belongs to. */
  orgId: string;
  /** Textual description of the project group. */
  description: string | undefined;
  /** When the project group was created (ISO 8601). */
  created: string | undefined;
}

export type ProjectGroup = Resource<
  "Braintrust.ProjectGroup",
  ProjectGroupProps,
  ProjectGroupAttributes,
  never,
  Providers,
  ProjectGroupLookup
>;

/**
 * Props for {@link ProjectGroup.lookup}: find a project group this stack
 * doesn't manage by its name.
 */
export interface ProjectGroupLookup {
  /** Project group name. */
  name: string;
}

/**
 * A Braintrust project group: a set of projects that share access. An ACL
 * on the group's `project_group_projects` object applies to every project
 * in it. A project can be in several groups. See
 * [Access control](https://www.braintrust.dev/docs/guides/access-control).
 *
 * Projects join a group through their own `projectGroupIds` prop, so each
 * project owns its memberships. Project groups carry no tags, so a group
 * found under an explicit `name` with no prior state is refused unless
 * adopted (`adopt(true)` or `--adopt`).
 *
 * Braintrust makes an owners group with each project group, named
 * `<name> owners` and holding the Owner role on it. Deleting the project
 * group deletes that owners group too, along with any members added to it.
 *
 * ### Creating a Project Group
 * **Example:** A project group with two projects in it
 * ```typescript
 * const team = yield* Braintrust.ProjectGroup("SupportTeam", {
 *   description: "Projects the support team works on",
 * });
 * const bot = yield* Braintrust.Project("Bot", {
 *   projectGroupIds: [team.projectGroupId],
 * });
 * const triage = yield* Braintrust.Project("Triage", {
 *   projectGroupIds: [team.projectGroupId],
 * });
 * ```
 *
 * ### Granting access to every project in a group
 * **Example:** Let a group read the group's projects
 * ```typescript
 * const team = yield* Braintrust.ProjectGroup("SupportTeam", {});
 * const readers = yield* Braintrust.Group("SupportReaders", {});
 * yield* Braintrust.Acl("ReadSupportProjects", {
 *   objectType: "project_group_projects",
 *   objectId: team.projectGroupId,
 *   groupId: readers.groupId,
 *   permission: "read",
 * });
 * ```
 *
 * ### Looking up an existing project group
 * **Example:** Add a project to a group made in the Braintrust UI
 * ```typescript
 * const team = Braintrust.ProjectGroup.lookup({ name: "Support" });
 * const project = yield* Braintrust.Project("Bot", {
 *   projectGroupIds: [team.projectGroupId],
 * });
 * ```
 *
 * @resource
 * @product Access control
 */
export const ProjectGroup = Resource<ProjectGroup>("Braintrust.ProjectGroup");

const toAttributes = (group: projectGroupsApi.ProjectGroup): ProjectGroupAttributes => ({
  projectGroupId: group.id,
  name: group.name,
  orgId: group.org_id,
  description: group.description || undefined,
  created: group.created ?? undefined,
});

const getById = (projectGroupId: string) =>
  projectGroupsApi.getProjectGroupByProjectGroupId({ project_group_id: projectGroupId }).pipe(
    Effect.map(unlessDeleted),
    Effect.catchTag("ResourceInaccessible", () => Effect.undefined),
  );

/** Braintrust's built-in Owner role, the same id in every organization. */
const OWNER_ROLE_ID = "7c1a37d9-00ac-4e61-b19a-499f4f4b30df";

const getGroup = (groupId: string) =>
  groupsApi.getGroupByGroupId({ group_id: groupId }).pipe(
    Effect.map(unlessDeleted),
    Effect.catchTag("ResourceInaccessible", () => Effect.undefined),
  );

/**
 * Whether a group has the name and description Braintrust gives the owners
 * group it makes with a project group: `<name> owners`, or `<name> owners (2)`
 * when that name is taken. The name is the project group's at creation: it
 * doesn't follow a rename.
 */
const isOwnersGroup = (group: groupsApi.Group) => {
  const name = /^(.+) owners(?: \(\d+\))?$/.exec(group.name)?.[1];
  return name !== undefined && group.description === `Owners of the ${name} project group`;
};

/**
 * The owners groups Braintrust made for a project group: those holding the
 * Owner role on it, named the way Braintrust names them, and created in the
 * same write as it. Another project group's owners group granted Owner here
 * matches the name but not the timestamp, so it is never one of them. Read
 * while the project group exists: Braintrust hides a deleted object's ACLs.
 */
const findOwnersGroups = Effect.fn(function* (projectGroupId: string) {
  const projectGroup = yield* getById(projectGroupId);
  if (!projectGroup?.created) return [];
  const acls = yield* Stream.runCollect(
    aclsApi.getAcl.items({
      object_type: "project_group",
      object_id: projectGroupId,
      role_id: OWNER_ROLE_ID,
    }),
  );
  const groupIds = new Set(
    acls.flatMap((acl) => (acl.role_id === OWNER_ROLE_ID && acl.group_id ? [acl.group_id] : [])),
  );
  const groups = yield* Effect.forEach([...groupIds], getGroup);
  return groups.filter(
    (group): group is groupsApi.Group =>
      group !== undefined && group.created === projectGroup.created && isOwnersGroup(group),
  );
});

const findByName = (name: string) =>
  projectGroupsApi.getProjectGroup.items({ project_group_name: name }).pipe(
    Stream.filter((group) => group.name === name && !group.deleted_at),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

export const ProjectGroupProvider = () =>
  Provider.effect(
    ProjectGroup,
    Effect.gen(function* () {
      return {
        stables: ["projectGroupId", "orgId"],
        lookup: Effect.fn(function* ({ name }) {
          const group = yield* findByName(name);
          return group ? toAttributes(group) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const group = yield* getById(output.projectGroupId);
            return group ? toAttributes(group) : undefined;
          }
          const name = yield* braintrustName(id, olds?.name);
          const group = yield* findByName(name);
          if (!group) return undefined;
          const attrs = toAttributes(group);
          // A generated name carries this instance's suffix, so it is ours.
          return olds?.name === undefined
            ? attrs
            : unownedUnlessPrevious(attrs, previous, "projectGroupId");
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* braintrustName(id, news.name);

          // Observe — by id once we have one (it survives renames), else by name.
          let group =
            (output ? yield* getById(output.projectGroupId) : undefined) ??
            (yield* findByName(name));

          // Ensure — POST returns the existing group of the same name
          // unchanged, so a concurrent create converges on one group.
          if (!group) {
            yield* session.note(`Creating project group ${name}...`);
            group = yield* projectGroupsApi.createProjectGroup({
              name,
              description: news.description,
            });
          }

          // Sync — PATCH only what differs. `null` leaves a description as
          // it is; `""` clears it. Membership belongs to each Project.
          const update: Omit<projectGroupsApi.UpdateProjectGroupRequest, "project_group_id"> = {};
          if (group.name !== name) update.name = name;
          if ((group.description || undefined) !== (news.description || undefined)) {
            update.description = news.description ?? "";
          }
          if (Object.keys(update).length > 0) {
            yield* session.note(`Updating project group ${name}...`);
            group = yield* projectGroupsApi.updateProjectGroup({
              project_group_id: group.id,
              ...update,
            });
          }

          return toAttributes(group);
        }),
        delete: Effect.fn(function* ({ output, session }) {
          // Braintrust leaves the owners group behind when the project group
          // goes. Delete it first: once the project group is gone its ACLs
          // no longer list, so a retry after a failure between the two
          // deletes could not find it.
          for (const group of yield* findOwnersGroups(output.projectGroupId)) {
            yield* session.note(`Deleting owners group ${group.name}...`);
            yield* groupsApi
              .deleteGroup({ group_id: group.id })
              .pipe(
                Effect.catchTag("ResourceInaccessible", () =>
                  confirmDeleted("group", group.id, getGroup(group.id)),
                ),
              );
          }
          yield* projectGroupsApi
            .deleteProjectGroup({ project_group_id: output.projectGroupId })
            .pipe(
              Effect.catchTag("ResourceInaccessible", () =>
                confirmDeleted(
                  "project group",
                  output.projectGroupId,
                  getById(output.projectGroupId),
                ),
              ),
            );
        }),
        list: Effect.fn(function* () {
          const groups = yield* Stream.runCollect(projectGroupsApi.getProjectGroup.items({}));
          return groups
            .filter((group) => !group.deleted_at && isGeneratedName(group.name))
            .map(toAttributes);
        }),
      };
    }),
  );
