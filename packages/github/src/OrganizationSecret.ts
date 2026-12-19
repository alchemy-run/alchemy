import * as Actions from "@distilled.cloud/github/actions";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import {
  desiredVisibility,
  encryptValue,
  type OrganizationVisibility,
  sameRepositoryIds,
} from "./internal.ts";
import type * as GitHub from "./Providers.ts";

export {
  type OrganizationVisibility,
  SelectedRepositoriesWithoutSelectedVisibility,
} from "./internal.ts";

export interface OrganizationSecretProps {
  /**
   * Organization login (e.g. `my-org`).
   */
  organization: string;

  /**
   * Secret name (e.g. `NPM_TOKEN`). GitHub upper-cases it and allows only
   * `[A-Z0-9_]`. Changing it replaces the secret.
   */
  name: string;

  /**
   * Secret value. Wrap with `Redacted.make` to keep it out of logs and
   * state. It is sealed with the organization's public key before upload.
   */
  value: Redacted.Redacted;

  /**
   * Which repositories can read the secret. `private` exposes it to private
   * and internal repositories only, so a public repository (and any fork
   * that runs its workflows) never sees it; widen it to `all` only for
   * values that are safe in public workflows.
   * @default "private"
   */
  visibility?: OrganizationVisibility;

  /**
   * IDs of the repositories that can read the secret, when `visibility` is
   * `selected` (setting it with any other visibility fails). Feed it the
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

export interface OrganizationSecretAttributes {
  /**
   * ISO-8601 timestamp of the last update, as GitHub reports it.
   */
  updatedAt: string;

  /**
   * The visibility GitHub reports for the secret.
   */
  visibility: OrganizationVisibility;
}

export interface OrganizationSecret extends Resource<
  "GitHub.OrganizationSecret",
  OrganizationSecretProps,
  OrganizationSecretAttributes,
  never,
  GitHub.Providers
> {}

/**
 * A GitHub Actions organization secret, shared with the organization's
 * repositories.
 *
 * The value is sealed with the organization's public key before upload, and
 * re-uploaded on every deploy (GitHub never returns it). `visibility`
 * decides which repositories can read it and defaults to `private`. Changing
 * `organization`, `name` or `baseUrl` replaces the secret; a new `value`,
 * `visibility` or repository selection updates it in place. Deleting the
 * resource deletes the secret from the organization.
 * A secret that already exists outside this stack is taken over only
 * with `--adopt`.
 *
 * The token needs the `admin:org` scope (classic) or the organization
 * "Secrets" permission (fine-grained / GitHub App).
 *
 * ### Organization Secrets
 * Share one secret with the organization's private repositories.
 *
 * **Example:** Create an Organization Secret
 * ```typescript
 * yield* GitHub.OrganizationSecret("npm-token", {
 *   organization: "my-org",
 *   name: "NPM_TOKEN",
 *   value: Redacted.make(npmToken),
 * });
 * ```
 *
 * ### Selected Repositories
 * Limit the secret to a few repositories by their IDs. `GitHub.Repository`
 * outputs the ID as `repoId`.
 *
 * **Example:** Share a Secret with One Repository
 * ```typescript
 * const repo = yield* GitHub.Repository("Api", {
 *   owner: "my-org",
 *   name: "api",
 * });
 *
 * yield* GitHub.OrganizationSecret("deploy-key", {
 *   organization: "my-org",
 *   name: "DEPLOY_KEY",
 *   value: Redacted.make(deployKey),
 *   visibility: "selected",
 *   selectedRepositoryIds: [repo.repoId],
 * });
 * ```
 *
 * @resource
 * @product Actions
 */
export const OrganizationSecret = Resource<OrganizationSecret>("GitHub.OrganizationSecret");

export const OrganizationSecretProvider = () =>
  Provider.succeed(OrganizationSecret, {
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
      const observed = yield* readSecret(olds);
      // With no state, the secret was created outside this stack: take it
      // over only with `--adopt`, since deploying overwrites its value and
      // destroying deletes it.
      return observed === undefined || output !== undefined ? observed : Unowned(observed);
    }),

    reconcile: Effect.fn(function* ({ news }) {
      const visibility = yield* desiredVisibility(news);
      // Ensure — `createOrUpdateOrgSecret` is an upsert. The value can't be
      // read back, so it is sealed and uploaded on every deploy, along with
      // the visibility.
      yield* upsertSecret(news, visibility);
      // Sync — the repository selection, diffed against what GitHub has.
      if (visibility === "selected" && news.selectedRepositoryIds !== undefined) {
        yield* syncSelectedRepositories(news, news.selectedRepositoryIds);
      }
      const observed = yield* readSecret(news);
      if (observed === undefined) {
        return yield* new OrganizationSecretMissing({
          organization: news.organization,
          secretName: news.name,
        });
      }
      return observed;
    }),

    delete: Effect.fn(function* ({ olds }) {
      yield* deleteSecret(olds);
    }),
  });

export class OrganizationSecretMissing extends Data.TaggedError("OrganizationSecretMissing")<{
  readonly organization: string;
  readonly secretName: string;
}> {
  override get message(): string {
    return `Organization secret ${this.secretName} in ${this.organization} is missing right after it was written`;
  }
}

const readSecret = Effect.fn(
  function* (props: OrganizationSecretProps) {
    const secret = yield* Actions.getOrgSecret({
      org: props.organization,
      secret_name: props.name,
    }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    return secret === undefined
      ? undefined
      : { updatedAt: secret.updated_at, visibility: secret.visibility };
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const upsertSecret = Effect.fn(
  function* (props: OrganizationSecretProps, visibility: OrganizationVisibility) {
    const publicKey = yield* Actions.getOrgPublicKey({ org: props.organization });
    const encrypted = yield* Effect.tryPromise(() =>
      encryptValue(Redacted.value(props.value), publicKey.key),
    );
    yield* Actions.createOrUpdateOrgSecret({
      org: props.organization,
      secret_name: props.name,
      encrypted_value: encrypted,
      key_id: publicKey.key_id,
      visibility,
      selected_repository_ids: visibility === "selected" ? props.selectedRepositoryIds : undefined,
    });
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const syncSelectedRepositories = Effect.fn(
  function* (props: OrganizationSecretProps, desired: number[]) {
    const scope = { org: props.organization, secret_name: props.name };
    const observed = yield* Stream.runCollect(
      Actions.listSelectedReposForOrgSecret.items({ ...scope, per_page: 100 }),
    );
    if (
      !sameRepositoryIds(
        observed.map((repo) => repo.id),
        desired,
      )
    ) {
      yield* Actions.setSelectedReposForOrgSecret({ ...scope, selected_repository_ids: desired });
    }
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const deleteSecret = Effect.fn(
  function* (props: OrganizationSecretProps) {
    yield* Actions.deleteOrgSecret({
      org: props.organization,
      secret_name: props.name,
    }).pipe(Effect.catchTag("NotFound", () => Effect.void));
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);
