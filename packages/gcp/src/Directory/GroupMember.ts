import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import { delegated } from "./Delegation.ts";
import { sameEmail } from "./internal.ts";

export type GroupMemberRole = "MEMBER" | "MANAGER" | "OWNER";

export type GroupMemberProps = {
  /**
   * The group: its id (`GCP.Directory.Group`'s `groupId`) or email.
   * Changing it replaces the membership.
   */
  group: string;
  /**
   * Email of the user or group to add. Changing it replaces the
   * membership.
   */
  email: string;
  /**
   * The member's role in the group.
   * @default "MEMBER"
   */
  role?: GroupMemberRole;
};

export type GroupMember = Resource<
  "GCP.Directory.GroupMember",
  GroupMemberProps,
  {
    /** Directory API id of the member (the user's or group's id). */
    memberId: string;
    /** The group the member belongs to, as given in `group`. */
    group: string;
    /** The member's email address. */
    email: string;
    /** The member's role in the group. */
    role: GroupMemberRole;
    /** `USER`, `GROUP`, `CUSTOMER` or `EXTERNAL`. */
    type: string | undefined;
    /** Membership status, e.g. `ACTIVE`. */
    status: string | undefined;
  },
  never,
  Providers
>;

/**
 * A user or group in a Google Workspace group.
 *
 * Requires the `admin.directory.group` scope in the service account's
 * domain-wide delegation (see the GCP profile's `workspaceAdmin` and `workspaceServiceAccount`).
 * Changing the role updates the membership in place; changing the group
 * or the member replaces it.
 *
 * ### Adding Members
 * **Example:** A group manager
 * ```typescript
 * const engineering = yield* GCP.Directory.Group("Engineering", {
 *   email: "engineering@example.com",
 * });
 * yield* GCP.Directory.GroupMember("LeadInEngineering", {
 *   group: engineering.groupId,
 *   email: "lead@example.com",
 *   role: "MANAGER",
 * });
 * ```
 *
 * **Example:** A group inside another group
 * ```typescript
 * yield* GCP.Directory.GroupMember("EngineeringInEveryone", {
 *   group: everyone.groupId,
 *   email: engineering.email,
 * });
 * ```
 *
 * @resource
 * @category Directory
 */
export const GroupMember = Resource<GroupMember>("GCP.Directory.GroupMember");

const roleOf = (value: string | undefined): GroupMemberRole =>
  value === "OWNER" || value === "MANAGER" ? value : "MEMBER";

const toAttrs = (member: directory.Member, group: string) => ({
  memberId: member.id ?? "",
  group,
  email: member.email ?? "",
  role: roleOf(member.role),
  type: member.type,
  status: member.status,
});

const getMember = (group: string, email: string) =>
  directory
    .getMembers({ groupKey: group, memberKey: email })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

export const GroupMemberProvider = () =>
  Provider.succeed(GroupMember, {
    stables: ["memberId", "group", "email", "type"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (olds.group !== news.group || !sameEmail(olds.email, news.email)) {
        return { action: "replace" } as const;
      }
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const group = output?.group ?? olds?.group;
      const email = output?.email ?? olds?.email;
      if (group === undefined || email === undefined) return undefined;
      const existing = yield* getMember(group, email);
      if (existing === undefined) return undefined;
      const attrs = toAttrs(existing, group);
      return output !== undefined ? attrs : Unowned(attrs);
    }, delegated("group")),

    reconcile: Effect.fn(function* ({ news }) {
      const role = news.role ?? "MEMBER";
      let current = yield* getMember(news.group, news.email);
      if (current === undefined) {
        current = yield* directory
          .insertMembers({ groupKey: news.group, email: news.email, role })
          .pipe(
            Effect.catchTag("Conflict", () =>
              directory.getMembers({ groupKey: news.group, memberKey: news.email }),
            ),
          );
      }
      if (roleOf(current.role) !== role) {
        current = yield* directory.patchMembers({
          groupKey: news.group,
          memberKey: current.id ?? news.email,
          role,
        });
      }
      return toAttrs(current, news.group);
    }, delegated("group")),

    delete: Effect.fn(function* ({ output }) {
      yield* directory
        .deleteMembers({ groupKey: output.group, memberKey: output.memberId || output.email })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }, delegated("group")),
  });
