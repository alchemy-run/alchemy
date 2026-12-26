import * as Actions from "@distilled.cloud/github/actions";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import { desiredVisibility, type OrganizationVisibility, sameRepositoryIds } from "./internal.ts";
import type * as GitHub from "./Providers.ts";

export interface OrganizationVariableProps {
  /**
   * Organization login (e.g. `my-org`).
   */
  organization: string;

  /**
   * Variable name (e.g. `AWS_REGION`). GitHub upper-cases it and allows only
   * `[A-Z0-9_]`. Changing it replaces the variable.
   */
  name: string;

  /**
   * Variable value. Variables are plain text and show up in workflow logs;
   * use `GitHub.OrganizationSecret` for anything sensitive.
   */
  value: string;

  /**
   * Which repositories can read the variable. `private` exposes it to
   * private and internal repositories only, so public repositories never
   * see it; widen it to `all` to share it with every repository.
   * @default "private"
   */
  visibility?: OrganizationVisibility;

  /**
   * IDs of the repositories that can read the variable, when `visibility`
   * is `selected` (setting it with any other visibility fails). Feed it the
   * `repoId` output of `GitHub.Repository`. Omit it to leave the selection
   * GitHub has alone.
   */
  selectedRepositoryIds?: number[];

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface OrganizationVariable extends Resource<
  "GitHub.OrganizationVariable",
  OrganizationVariableProps,
  {
    /**
     * ISO-8601 timestamp of the last update, as GitHub reports it.
     */
    updatedAt: string;

    /**
     * The visibility GitHub reports for the variable.
     */
    visibility: OrganizationVisibility;

    /**
     * The variable's value, as GitHub reports it.
     */
    value: string;
  },
  never,
  GitHub.Providers
> {}

/**
 * A GitHub Actions organization variable, shared with the organization's
 * repositories.
 *
 * Variables hold plain-text configuration such as regions or account IDs
 * that workflows read as `${{ vars.NAME }}`. `visibility` decides which
 * repositories can read it and defaults to `private`. Changing
 * `organization`, `name` or `baseUrl` replaces the variable; a new `value`,
 * `visibility` or repository selection updates it in place. Deleting the
 * resource deletes the variable from the organization.
 * A variable that already exists outside this stack is taken over only
 * with `--adopt`.
 *
 * The token needs the `admin:org` scope (classic) or the organization
 * "Variables" permission (fine-grained / GitHub App).
 *
 * ### Organization Variables
 * Share one value with the organization's private repositories.
 *
 * **Example:** Create an Organization Variable
 * ```typescript
 * yield* GitHub.OrganizationVariable("aws-region", {
 *   organization: "my-org",
 *   name: "AWS_REGION",
 *   value: "us-east-1",
 * });
 * ```
 *
 * ### Selected Repositories
 * Limit the variable to a few repositories by their IDs. `GitHub.Repository`
 * outputs the ID as `repoId`.
 *
 * **Example:** Share a Variable with One Repository
 * ```typescript
 * const repo = yield* GitHub.Repository("Api", {
 *   owner: "my-org",
 *   name: "api",
 * });
 *
 * yield* GitHub.OrganizationVariable("api-url", {
 *   organization: "my-org",
 *   name: "API_URL",
 *   value: "https://api.example.com",
 *   visibility: "selected",
 *   selectedRepositoryIds: [repo.repoId],
 * });
 * ```
 *
 * @resource
 * @product Actions
 */
export const OrganizationVariable = Resource<OrganizationVariable>("GitHub.OrganizationVariable");

export const OrganizationVariableProvider = () =>
  Provider.succeed(OrganizationVariable, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.organization.toLowerCase() !== olds.organization.toLowerCase() ||
        news.name.toUpperCase() !== olds.name.toUpperCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const variable = yield* getVariable(olds);
      if (variable === undefined) return undefined;
      // With no state, the variable was created outside this stack: take it
      // over only with `--adopt`, since destroying deletes it.
      return output === undefined ? Unowned(attributesOf(variable)) : attributesOf(variable);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const visibility = yield* desiredVisibility(news);
      const selected = visibility === "selected" ? news.selectedRepositoryIds : undefined;

      // Observe.
      let observed = yield* getVariable(news);

      // Ensure — create it with everything at once. A concurrent create
      // (409) is a race: fall through and converge what's there.
      if (observed === undefined) {
        yield* createVariable(news, visibility, selected);
        observed = yield* getVariable(news);
        if (observed === undefined) {
          return yield* new OrganizationVariableMissing({
            organization: news.organization,
            variableName: news.name,
          });
        }
      }

      // Sync — PATCH only the fields that differ from what GitHub has.
      const valueChanged = observed.value !== news.value;
      const visibilityChanged = observed.visibility !== visibility;
      if (valueChanged || visibilityChanged) {
        yield* updateVariable(news, {
          value: valueChanged ? news.value : undefined,
          visibility: visibilityChanged ? visibility : undefined,
          selected_repository_ids: visibilityChanged ? selected : undefined,
        });
      }
      if (selected !== undefined) {
        yield* syncSelectedRepositories(news, selected);
      }

      const final = valueChanged || visibilityChanged ? yield* getVariable(news) : observed;
      if (final === undefined) {
        return yield* new OrganizationVariableMissing({
          organization: news.organization,
          variableName: news.name,
        });
      }
      return attributesOf(final);
    }),

    delete: Effect.fn(function* ({ olds }) {
      yield* deleteVariable(olds);
    }),
  });

export class OrganizationVariableMissing extends Data.TaggedError("OrganizationVariableMissing")<{
  readonly organization: string;
  readonly variableName: string;
}> {
  override get message(): string {
    return `Organization variable ${this.variableName} in ${this.organization} is missing right after it was written`;
  }
}

const attributesOf = (variable: Actions.OrganizationActionsVariable) => ({
  updatedAt: variable.updated_at,
  visibility: variable.visibility,
  value: variable.value,
});

const getVariable = Effect.fn(
  function* (props: OrganizationVariableProps) {
    return yield* Actions.getOrgVariable({ org: props.organization, name: props.name }).pipe(
      Effect.catchTag("NotFound", () => Effect.undefined),
    );
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const createVariable = Effect.fn(
  function* (
    props: OrganizationVariableProps,
    visibility: OrganizationVisibility,
    selected: number[] | undefined,
  ) {
    yield* Actions.createOrgVariable({
      org: props.organization,
      name: props.name,
      value: props.value,
      visibility,
      selected_repository_ids: selected,
    }).pipe(Effect.catchTag("Conflict", () => Effect.void));
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const updateVariable = Effect.fn(
  function* (
    props: OrganizationVariableProps,
    delta: {
      value: string | undefined;
      visibility: OrganizationVisibility | undefined;
      selected_repository_ids: number[] | undefined;
    },
  ) {
    yield* Actions.updateOrgVariable({ org: props.organization, name: props.name, ...delta });
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const syncSelectedRepositories = Effect.fn(
  function* (props: OrganizationVariableProps, desired: number[]) {
    const scope = { org: props.organization, name: props.name };
    const observed = yield* Stream.runCollect(
      Actions.listSelectedReposForOrgVariable.items({ ...scope, per_page: 100 }),
    );
    if (
      !sameRepositoryIds(
        observed.map((repo) => repo.id),
        desired,
      )
    ) {
      yield* Actions.setSelectedReposForOrgVariable({ ...scope, selected_repository_ids: desired });
    }
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const deleteVariable = Effect.fn(
  function* (props: OrganizationVariableProps) {
    yield* Actions.deleteOrgVariable({ org: props.organization, name: props.name }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
    );
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);
