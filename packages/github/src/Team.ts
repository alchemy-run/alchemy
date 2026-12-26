import * as Teams from "@distilled.cloud/github/teams";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

export interface TeamProps {
  /**
   * Organization login that owns the team.
   */
  organization: string;

  /**
   * Team name, unique within the organization. Renaming the team updates it
   * in place, which also changes its `slug`.
   */
  name: string;

  /**
   * Team description. Omit it to leave GitHub's value alone.
   */
  description?: string;

  /**
   * Who can see the team.
   * - `secret` — only organization owners and members of the team
   * - `closed` — every member of the organization
   *
   * Nested teams (a team with a parent, or one used as a parent) must be
   * `closed`. Omit it to leave GitHub's value alone; GitHub creates a team
   * as `secret`, or `closed` when it has a parent.
   */
  privacy?: "secret" | "closed";

  /**
   * Whether `@`-mentioning the team notifies its members. Omit it to leave
   * GitHub's value alone; GitHub enables notifications by default.
   */
  notificationSetting?: "notifications_enabled" | "notifications_disabled";

  /**
   * The id of the parent team, usually another `GitHub.Team`'s `teamId`.
   * `null` detaches the team from its parent; omitting it leaves the
   * current parent alone.
   */
  parentTeamId?: number | null;

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the team.
   */
  baseUrl?: string;
}

export interface TeamAttributes {
  /**
   * Numeric team id. Stable across renames.
   */
  teamId: number;

  /**
   * URL-friendly team name (e.g. `platform-team`), used by `GitHub.TeamAccess`
   * and `GitHub.TeamMembership`. Changes when the team is renamed.
   */
  slug: string;

  /**
   * GraphQL node id of the team.
   */
  nodeId: string;

  /**
   * Web URL of the team page.
   */
  htmlUrl: string;

  /**
   * Team name as GitHub reports it.
   */
  name: string;

  /**
   * Team description, if any.
   */
  description: string | undefined;

  /**
   * Observed team visibility.
   */
  privacy: "secret" | "closed" | undefined;

  /**
   * Observed notification setting.
   */
  notificationSetting: "notifications_enabled" | "notifications_disabled" | undefined;

  /**
   * Id of the parent team, if the team is nested.
   */
  parentTeamId: number | undefined;
}

export interface Team extends Resource<
  "GitHub.Team",
  TeamProps,
  TeamAttributes,
  never,
  GitHub.Providers
> {}

/**
 * A team in a GitHub organization.
 *
 * Teams group organization members so you can grant repository access to the
 * group (`GitHub.TeamAccess`) instead of to each user. Renaming a team
 * updates it in place: its `teamId` stays and its `slug` changes, so pass
 * `team.slug` to resources that reference it. Changing `organization` or
 * `baseUrl` replaces the team.
 *
 * GitHub adds the user who creates a team as its maintainer. When Alchemy
 * creates the team, that is the user behind the deploy token; remove them
 * in the GitHub UI or manage the role with `GitHub.TeamMembership` if that
 * is not wanted.
 *
 * Settings you omit (`description`, `privacy`, `notificationSetting`,
 * `parentTeamId`) keep the value GitHub has. Destroying the resource deletes
 * the team, which also removes its repository access grants and its child
 * teams.
 *
 * An existing team with the same name is foreign until you opt in with
 * `adopt(true)` or `--adopt`; adoption then converges it to the declared
 * props in place.
 *
 * The token needs the `admin:org` scope.
 *
 * ### Creating a Team
 * **Example:** Basic Team
 * ```typescript
 * const team = yield* GitHub.Team("platform", {
 *   organization: "my-org",
 *   name: "Platform",
 *   description: "Owns the platform services",
 *   privacy: "closed",
 * });
 * ```
 *
 * ### Nested Teams
 * Child teams inherit their parent's repository access. Both teams must be
 * `closed`.
 *
 * **Example:** Child Team
 * ```typescript
 * const engineering = yield* GitHub.Team("engineering", {
 *   organization: "my-org",
 *   name: "Engineering",
 *   privacy: "closed",
 * });
 *
 * yield* GitHub.Team("frontend", {
 *   organization: "my-org",
 *   name: "Frontend",
 *   privacy: "closed",
 *   parentTeamId: engineering.teamId,
 * });
 * ```
 *
 * ### Granting Repository Access
 * **Example:** Give a Team Push Access
 * ```typescript
 * const team = yield* GitHub.Team("platform", {
 *   organization: "my-org",
 *   name: "Platform",
 * });
 *
 * yield* GitHub.TeamAccess("platform-api", {
 *   owner: "my-org",
 *   repository: "api",
 *   teamSlug: team.slug,
 *   permission: "push",
 * });
 * ```
 *
 * ### Adopting an Existing Team
 * **Example:** Take Over a Team Created in the UI
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * yield* GitHub.Team("platform", {
 *   organization: "my-org",
 *   name: "Platform",
 * }).pipe(adopt(true));
 * ```
 *
 * @resource
 * @product Organization
 */
export const Team = Resource<Team>("GitHub.Team");

export const TeamProvider = () =>
  Provider.succeed(Team, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.organization.toLowerCase() !== olds.organization.toLowerCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
    }),

    read: Effect.fn(
      function* ({ olds, output }) {
        if (output !== undefined) {
          const observed = yield* findTeam(olds.organization, output);
          return observed === undefined ? undefined : attrsOf(observed);
        }
        const observed = yield* getTeamByName(olds.organization, olds.name);
        return observed === undefined ? undefined : Unowned(attrsOf(observed));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news, output }) {
        const org = news.organization;

        // Observe — by the id we created, else by the name we'd create.
        let observed =
          output !== undefined
            ? yield* findTeam(org, output)
            : yield* getTeamByName(org, news.name);

        // Ensure — a name GitHub already has is a race, not a failure.
        if (observed === undefined) {
          observed = yield* Teams.create({
            org,
            name: news.name,
            description: news.description,
            privacy: news.privacy,
            notification_setting: news.notificationSetting,
            parent_team_id: news.parentTeamId ?? undefined,
          }).pipe(
            Effect.catchTag("UnprocessableEntity", (error) =>
              Effect.flatMap(getTeamByName(org, news.name), (team) =>
                team === undefined ? Effect.fail(error) : Effect.succeed(team),
              ),
            ),
          );
        }

        // Sync — send only the settings that differ from what GitHub has.
        const delta: Omit<Teams.UpdateInOrgRequest, "org" | "team_slug"> = {};
        if (observed.name !== news.name) delta.name = news.name;
        if (news.description !== undefined && (observed.description ?? "") !== news.description) {
          delta.description = news.description;
        }
        if (news.privacy !== undefined && observed.privacy !== news.privacy) {
          delta.privacy = news.privacy;
        }
        if (
          news.notificationSetting !== undefined &&
          observed.notification_setting !== news.notificationSetting
        ) {
          delta.notification_setting = news.notificationSetting;
        }
        if (
          news.parentTeamId !== undefined &&
          (observed.parent?.id ?? null) !== news.parentTeamId
        ) {
          delta.parent_team_id = news.parentTeamId;
        }
        if (Object.keys(delta).length > 0) {
          observed = yield* Teams.updateInOrg({ org, team_slug: observed.slug, ...delta });
        }

        return attrsOf(observed);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    delete: Effect.fn(
      function* ({ olds, output }) {
        // Resolve by id so a team renamed outside Alchemy is still deleted.
        const observed = yield* findTeam(olds.organization, output);
        if (observed === undefined) return;
        yield* Teams.deleteInOrg({ org: olds.organization, team_slug: observed.slug }).pipe(
          Effect.catchTag("NotFound", () => Effect.void),
        );
        // GitHub deletes a team in the background; wait (bounded) until its
        // slug is free so a team recreated with the same name doesn't collide.
        yield* getTeam(olds.organization, observed.slug).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (team) => team?.id !== observed.id,
            times: 15,
          }),
        );
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

/**
 * GitHub's slug for a team name: lower-cased, with every run of characters
 * other than letters, digits and `_` turned into `-`.
 */
const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "");

const getTeam = (org: string, slug: string) =>
  Teams.getByName({ org, team_slug: slug }).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/**
 * The team named `name`. GitHub redirects a renamed team's old slug to the
 * team, so a slug lookup alone could match a team with another name.
 */
const getTeamByName = (org: string, name: string) => {
  const slug = slugOf(name);
  return Effect.map(getTeam(org, slug), (team) => (team?.slug === slug ? team : undefined));
};

/**
 * The team with `teamId`: GitHub has no lookup by id in an organization, so
 * try the last known slug and fall back to listing the organization's teams.
 */
const findTeam = Effect.fn(function* (org: string, known: { teamId: number; slug: string }) {
  const bySlug = yield* getTeam(org, known.slug);
  if (bySlug?.id === known.teamId) return bySlug;
  const teams = yield* Stream.runCollect(Teams.list.items({ org, per_page: 100 })).pipe(
    Effect.catchTag("NotFound", () => Effect.succeed([])),
  );
  const match = teams.find((team) => team.id === known.teamId);
  return match === undefined ? undefined : yield* getTeam(org, match.slug);
});

const attrsOf = (team: Teams.TeamFull): TeamAttributes => ({
  teamId: team.id,
  slug: team.slug,
  nodeId: team.node_id,
  htmlUrl: team.html_url,
  name: team.name,
  description: team.description ?? undefined,
  privacy: team.privacy,
  notificationSetting: team.notification_setting,
  parentTeamId: team.parent?.id ?? undefined,
});
