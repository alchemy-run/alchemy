import * as Orgs from "@distilled.cloud/github/orgs";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

export interface OrganizationMembershipProps {
  /**
   * Organization login.
   */
  organization: string;

  /**
   * GitHub username to invite or manage.
   */
  username: string;

  /**
   * Role in the organization.
   * - `member` — a regular organization member
   * - `admin` — an organization owner
   *
   * When omitted, a new member is invited as `member` and an existing
   * member keeps their current role.
   */
  role?: "admin" | "member";

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the membership.
   */
  baseUrl?: string;
}

export interface OrganizationMembership extends Resource<
  "GitHub.OrganizationMembership",
  OrganizationMembershipProps,
  {
    /**
     * Role in the organization, as GitHub reports it.
     */
    role: "admin" | "member" | "billing_manager";

    /**
     * `pending` until the user accepts the invitation, then `active`.
     */
    state: "active" | "pending";
  },
  never,
  GitHub.Providers
> {}

/**
 * A user's membership of a GitHub organization.
 *
 * A user who is not yet in the organization gets an invitation by email and
 * on GitHub; the membership stays `pending` until they accept it. Changing
 * `organization`, `username` or `baseUrl` replaces the membership; a new
 * `role` updates it in place (for a pending invitation, it changes the role
 * the user will get).
 *
 * Memberships default to **retain** on removal: destroying the stack leaves
 * the user in the organization. Removing someone by accident costs them
 * their access to every repository and team in it, and re-inviting needs
 * them to accept again, so removal is opt-in, as for `GitHub.Collaborator`.
 * Wrap the resource in {@link destroy}() from `alchemy/RemovalPolicy` to
 * remove the member, or cancel the pending invitation, on destroy.
 *
 * Never declare the deploying user here with `destroy()`: removing them
 * from the organization can lock them out of it.
 *
 * The token needs the `admin:org` scope, and its user must be an owner of
 * the organization.
 *
 * ### Inviting Members
 * **Example:** Invite a Member
 * ```typescript
 * yield* GitHub.OrganizationMembership("alice", {
 *   organization: "my-org",
 *   username: "alice",
 * });
 * ```
 *
 * **Example:** Make a User an Organization Owner
 * ```typescript
 * yield* GitHub.OrganizationMembership("bob", {
 *   organization: "my-org",
 *   username: "bob",
 *   role: "admin",
 * });
 * ```
 *
 * ### Removing Members
 * **Example:** Remove the Member on Destroy
 * ```typescript
 * import { destroy } from "alchemy/RemovalPolicy";
 *
 * yield* GitHub.OrganizationMembership("contractor", {
 *   organization: "my-org",
 *   username: "contractor",
 * }).pipe(destroy());
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationMembership = Resource<OrganizationMembership>(
  "GitHub.OrganizationMembership",
  { defaultRemovalPolicy: "retain" },
);

export const OrganizationMembershipProvider = () =>
  Provider.succeed(OrganizationMembership, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.organization.toLowerCase() !== olds.organization.toLowerCase() ||
        news.username.toLowerCase() !== olds.username.toLowerCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
    }),

    read: Effect.fn(
      function* ({ olds }) {
        return yield* getMembership(olds);
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news }) {
        // Observe, then PUT only when the user is missing or has another
        // role. An omitted role leaves an existing member's role alone, so
        // declaring an owner never demotes them.
        const observed = yield* getMembership(news);
        if (observed !== undefined && (news.role === undefined || observed.role === news.role)) {
          return observed;
        }
        const membership = yield* Orgs.setMembershipForUser({
          org: news.organization,
          username: news.username,
          role: news.role ?? "member",
        });
        return { role: membership.role, state: membership.state };
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    delete: Effect.fn(
      function* ({ olds }) {
        // Removes an active member, or cancels a pending invitation.
        yield* Orgs.removeMembershipForUser({
          org: olds.organization,
          username: olds.username,
        }).pipe(Effect.catchTag("NotFound", () => Effect.void));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

const getMembership = (props: OrganizationMembershipProps) =>
  Orgs.getMembershipForUser({ org: props.organization, username: props.username }).pipe(
    Effect.map((membership) => ({ role: membership.role, state: membership.state })),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );
