import * as Teams from "@distilled.cloud/github/teams";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

export interface TeamMembershipProps {
  /**
   * Organization login that owns the team.
   */
  organization: string;

  /**
   * Team slug, usually a `GitHub.Team`'s `slug`.
   */
  teamSlug: string;

  /**
   * GitHub username to put on the team.
   */
  username: string;

  /**
   * Role on the team.
   * - `member` — a regular team member
   * - `maintainer` — can add and remove members and edit the team
   *
   * @default "member"
   */
  role?: "member" | "maintainer";

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the membership.
   */
  baseUrl?: string;
}

export interface TeamMembership extends Resource<
  "GitHub.TeamMembership",
  TeamMembershipProps,
  {
    /**
     * Role on the team.
     */
    role: "member" | "maintainer";

    /**
     * `active` once the user is on the team; `pending` while they have not
     * yet accepted an invitation to the organization.
     */
    state: "active" | "pending";
  },
  never,
  GitHub.Providers
> {}

/**
 * A user's membership of a GitHub organization team.
 *
 * Adding a user who is not yet a member of the organization sends them an
 * invitation to it, and the membership stays `pending` until they accept.
 * Changing `organization`, `teamSlug`, `username` or `baseUrl` replaces the
 * membership; a new `role` updates it in place. Destroying it removes the
 * user from the team only, never from the organization.
 *
 * GitHub makes whoever creates a team its maintainer, so declaring the
 * deploying user on a team Alchemy created takes over that existing
 * membership and sets its role. GitHub always reports an organization owner
 * as a `maintainer` of its teams, so for an owner the `role` attribute stays
 * `maintainer` even when `member` is declared.
 *
 * The token needs the `admin:org` scope.
 *
 * ### Adding Team Members
 * **Example:** Add a Member to a Team
 * ```typescript
 * const team = yield* GitHub.Team("platform", {
 *   organization: "my-org",
 *   name: "Platform",
 * });
 *
 * yield* GitHub.TeamMembership("alice", {
 *   organization: "my-org",
 *   teamSlug: team.slug,
 *   username: "alice",
 * });
 * ```
 *
 * **Example:** Make a User a Team Maintainer
 * ```typescript
 * yield* GitHub.TeamMembership("bob", {
 *   organization: "my-org",
 *   teamSlug: team.slug,
 *   username: "bob",
 *   role: "maintainer",
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const TeamMembership = Resource<TeamMembership>("GitHub.TeamMembership");

export const TeamMembershipProvider = () =>
  Provider.succeed(TeamMembership, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.organization !== olds.organization ||
        news.teamSlug !== olds.teamSlug ||
        news.username !== olds.username ||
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
        const role = news.role ?? "member";
        // Observe, then PUT only when the user is missing or has another role.
        const observed = yield* getMembership(news);
        if (observed !== undefined && observed.role === role) return observed;
        const membership = yield* Teams.addOrUpdateMembershipForUserInOrg({
          org: news.organization,
          team_slug: news.teamSlug,
          username: news.username,
          role,
        });
        return { role: membership.role, state: membership.state };
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    delete: Effect.fn(
      function* ({ olds }) {
        yield* Teams.removeMembershipForUserInOrg({
          org: olds.organization,
          team_slug: olds.teamSlug,
          username: olds.username,
        }).pipe(Effect.catchTag("NotFound", () => Effect.void));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

const getMembership = (props: TeamMembershipProps) =>
  Teams.getMembershipForUserInOrg({
    org: props.organization,
    team_slug: props.teamSlug,
    username: props.username,
  }).pipe(
    Effect.map((membership) => ({ role: membership.role, state: membership.state })),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );
