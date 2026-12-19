import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";

/** The organization role an invite grants. The API cannot invite an admin. */
export type InviteRole = "user" | "developer" | "billing" | "claude_code_user" | "managed";

export interface InviteProps {
  /** The address the invite is sent to. Changing it replaces the invite. */
  email: string;
  /**
   * The organization role the person gets when they accept. An invite
   * cannot be edited: changing it replaces the invite.
   */
  role: InviteRole;
}

export interface InviteAttributes {
  /** The invite's id (`invite_…`). */
  inviteId: string;
  /** The address the invite was sent to. */
  email: string;
  /** The organization role the invite grants. */
  role: string;
  /** `pending`, `accepted`, `expired` or `deleted`. */
  status: string;
  /** When the invite stops working, RFC 3339. */
  expiresAt: string;
}

export interface Invite extends Resource<
  "Anthropic.Invite",
  InviteProps,
  InviteAttributes,
  never,
  Providers
> {}

/**
 * An invitation to join your organization. Deploying it emails the person
 * a link; once they accept, they are a member with the role you gave, and
 * you can add them to workspaces with {@link WorkspaceMember}.
 *
 * An invite expires after 21 days. A deploy after that sends a new one. An
 * accepted invite is left as it is: destroying the resource does not remove
 * the member.
 *
 * Managing invites takes the organization's Admin API key (`adminApiKey`
 * in the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`).
 * @see https://platform.claude.com/docs/en/api/admin-api/organization_invites/create-invite
 *
 * ### Inviting someone
 * **Example:** Invite a developer
 * ```typescript
 * const invite = yield* Anthropic.Invite("Alice", {
 *   email: "alice@example.com",
 *   role: "developer",
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const Invite = Resource<Invite>("Anthropic.Invite");

const toAttributes = (invite: organizations.InviteSchema): InviteAttributes => ({
  inviteId: invite.id,
  email: invite.email,
  role: invite.role,
  status: invite.status,
  expiresAt: invite.expires_at,
});

const observeInvite = (inviteId: string) =>
  organizations.getInvite({ invite_id: inviteId }).pipe(
    Effect.map((invite): organizations.InviteSchema | undefined => invite),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

/** The invite to this address that can still be accepted, or was. */
const findLive = (email: string) =>
  organizations.listInvites.items({ email }).pipe(
    Stream.filter((invite) => invite.status === "pending" || invite.status === "accepted"),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

const isLive = (invite: organizations.InviteSchema | undefined) =>
  invite !== undefined && (invite.status === "pending" || invite.status === "accepted");

export const InviteProvider = () =>
  Provider.effect(
    Invite,
    Effect.gen(function* () {
      return {
        stables: ["inviteId", "email"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (news.email !== output.email) return { action: "replace" } as const;
          // An invite's role is fixed. The old invite is withdrawn first, so
          // the new one is not taken for the pending invite to this address.
          if (news.role !== output.role) {
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          const invite =
            output !== undefined
              ? yield* observeInvite(output.inviteId)
              : olds === undefined
                ? undefined
                : yield* findLive(olds.email);
          if (invite === undefined || invite.status === "deleted") return undefined;
          // An invite this stack has no record of sending is somebody else's.
          return output !== undefined ? toAttributes(invite) : Unowned(toAttributes(invite));
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the invite in state while it can still be accepted,
          // else a live one to the same address.
          const known = output === undefined ? undefined : yield* observeInvite(output.inviteId);
          let invite = isLive(known) ? known : yield* findLive(news.email);

          // Ensure — an expired or deleted invite is sent again.
          if (invite === undefined) {
            yield* session.note(`Inviting ${news.email}...`);
            invite = yield* organizations
              .createInvite({ email: news.email, role: news.role })
              .pipe(asAdmin);
          }
          return toAttributes(invite);
        }),
        // Only an invite nobody accepted is withdrawn: a member stays.
        delete: Effect.fn(function* ({ output }) {
          const invite = yield* observeInvite(output.inviteId);
          if (invite === undefined || invite.status !== "pending") return;
          yield* organizations.deleteInvite({ invite_id: output.inviteId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
            asAdmin,
          );
        }),
        // An invite carries no marker of who sent it, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): InviteAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
