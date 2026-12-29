import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { delegated } from "./Delegation.ts";
import { sameEmail } from "./internal.ts";

export type GroupProps = {
  /**
   * The group's email address. Changing it renames the group in place;
   * the previous address stays on the group as an alias.
   */
  email: string;
  /**
   * Display name of the group.
   * @default the local part of `email`
   */
  name?: string;
  /**
   * What the group is for, shown to members. Left unchanged when omitted.
   */
  description?: string;
};

export type Group = Resource<
  "GCP.Directory.Group",
  GroupProps,
  {
    /** Immutable Directory API group id. */
    groupId: string;
    /** The group's email address. */
    email: string;
    /** Display name of the group. */
    name: string;
    /** Description of the group. */
    description: string | undefined;
    /** Email aliases of the group. */
    aliases: string[];
    /** Whether an administrator, rather than a user, created the group. */
    adminCreated: boolean;
  },
  never,
  Providers
>;

/**
 * A Google Workspace group: a shared address that delivers to its members
 * and that Drive, Calendar and Google Cloud IAM can grant access to.
 *
 * Requires the `admin.directory.group` scope in the service account's
 * domain-wide delegation (see the GCP profile's `workspaceAdmin` and `workspaceServiceAccount`).
 * Renaming the email updates the group in place. An existing group is
 * reported as unowned until adopted.
 *
 * ### Creating a Group
 * **Example:** A team mailing list
 * ```typescript
 * const engineering = yield* GCP.Directory.Group("Engineering", {
 *   email: "engineering@example.com",
 *   name: "Engineering",
 *   description: "Everyone who ships code",
 * });
 * ```
 *
 * ### Adding Members
 * **Example:** A user as a member of a group
 * ```typescript
 * const ada = yield* GCP.Directory.User("Ada", {
 *   primaryEmail: "ada@example.com",
 *   givenName: "Ada",
 *   familyName: "Lovelace",
 *   password: Redacted.make("correct-horse-battery-staple"),
 * });
 * yield* GCP.Directory.GroupMember("AdaInEngineering", {
 *   group: engineering.groupId,
 *   email: ada.primaryEmail,
 * });
 * ```
 *
 * @resource
 * @category Directory
 */
export const Group = Resource<Group>("GCP.Directory.Group");

/** The group's address already belongs to a user, an alias or another group. */
export class GroupEmailTaken extends Data.TaggedError("GCP.Directory.GroupEmailTaken")<{
  readonly email: string;
}> {}

const toAttrs = (group: directory.Group) => ({
  groupId: group.id ?? "",
  email: group.email ?? "",
  name: group.name ?? "",
  description: group.description,
  aliases: [...(group.aliases ?? [])],
  adminCreated: group.adminCreated ?? false,
});

const getGroup = (groupKey: string | undefined) =>
  groupKey === undefined || groupKey.length === 0
    ? Effect.undefined
    : directory.getGroups({ groupKey }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const changedFields = (current: directory.Group, news: GroupProps) => ({
  ...(!sameEmail(current.email, news.email) ? { email: news.email } : {}),
  ...(news.name !== undefined && news.name !== current.name ? { name: news.name } : {}),
  ...(news.description !== undefined && news.description !== (current.description ?? "")
    ? { description: news.description }
    : {}),
});

export const GroupProvider = () =>
  Provider.succeed(Group, {
    stables: ["groupId", "adminCreated"],

    read: Effect.fn(function* ({ olds, output }) {
      const existing = (yield* getGroup(output?.groupId)) ?? (yield* getGroup(olds?.email));
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing);
      return output !== undefined ? attrs : Unowned(attrs);
    }, delegated("group")),

    reconcile: Effect.fn(function* ({ news, output }) {
      let current = (yield* getGroup(output?.groupId)) ?? (yield* getGroup(news.email));
      if (current === undefined) {
        current = yield* directory
          .insertGroups({
            email: news.email,
            ...(news.name !== undefined ? { name: news.name } : {}),
            ...(news.description !== undefined ? { description: news.description } : {}),
          })
          .pipe(Effect.catchTag("Conflict", () => getGroup(news.email)));
      }
      if (current === undefined) {
        // A Conflict on insert with no group to read back: the address
        // belongs to a user or an alias.
        return yield* new GroupEmailTaken({ email: news.email });
      }
      const patch = changedFields(current, news);
      if (Object.keys(patch).length > 0) {
        current = yield* directory.patchGroups({ groupKey: current.id ?? news.email, ...patch });
      }
      return toAttrs(current);
    }, delegated("group")),

    delete: Effect.fn(function* ({ output }) {
      if (output.groupId.length === 0) return;
      yield* directory
        .deleteGroups({ groupKey: output.groupId })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }, delegated("group")),
  });
