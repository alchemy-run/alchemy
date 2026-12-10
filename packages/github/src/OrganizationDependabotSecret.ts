import * as Dependabot from "@distilled.cloud/github/dependabot";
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
import type {
  OrganizationSecretAttributes,
  OrganizationSecretProps,
} from "./OrganizationSecret.ts";
import type * as GitHub from "./Providers.ts";

/**
 * The same props as `GitHub.OrganizationSecret`: `organization`, `name`,
 * `value`, `visibility` (default `private`), `selectedRepositoryIds` and
 * `baseUrl`.
 */
export interface OrganizationDependabotSecretProps extends OrganizationSecretProps {}

export interface OrganizationDependabotSecret extends Resource<
  "GitHub.OrganizationDependabotSecret",
  OrganizationDependabotSecretProps,
  OrganizationSecretAttributes,
  never,
  GitHub.Providers
> {}

/**
 * A Dependabot organization secret, shared with the organization's
 * repositories.
 *
 * Workflow runs that Dependabot triggers read secrets from the Dependabot
 * store instead of the Actions store, so an organization secret those runs
 * need must be declared here as well as in `GitHub.OrganizationSecret`. It
 * takes the same props. The value is sealed with the organization's
 * Dependabot public key and re-uploaded on every deploy. `visibility`
 * defaults to `private`. Changing `organization`, `name` or `baseUrl`
 * replaces the secret; a new `value`, `visibility` or repository selection
 * updates it in place. Deleting the resource deletes the secret from the
 * organization.
 * A secret that already exists outside this stack is taken over only
 * with `--adopt`.
 *
 * The token needs the `admin:org` scope (classic) or the organization
 * "Dependabot secrets" permission (fine-grained / GitHub App).
 *
 * ### Organization Secrets
 * Share a secret with Dependabot runs in the organization's private
 * repositories.
 *
 * **Example:** Create a Dependabot Organization Secret
 * ```typescript
 * yield* GitHub.OrganizationDependabotSecret("npm-token", {
 *   organization: "my-org",
 *   name: "NPM_TOKEN",
 *   value: Redacted.make(npmToken),
 * });
 * ```
 *
 * ### Sharing a Secret with Actions
 * A workflow that runs on both Dependabot and regular pushes needs the same
 * secret in both stores.
 *
 * **Example:** Declare the Same Secret for Actions and Dependabot
 * ```typescript
 * const repo = yield* GitHub.Repository("Api", { owner: "my-org", name: "api" });
 * const npm = {
 *   organization: "my-org",
 *   name: "NPM_TOKEN",
 *   value: Redacted.make(npmToken),
 *   visibility: "selected",
 *   selectedRepositoryIds: [repo.repoId],
 * } as const;
 *
 * yield* GitHub.OrganizationSecret("npm-token", npm);
 * yield* GitHub.OrganizationDependabotSecret("npm-token-dependabot", npm);
 * ```
 *
 * @resource
 * @product Dependabot
 */
export const OrganizationDependabotSecret = Resource<OrganizationDependabotSecret>(
  "GitHub.OrganizationDependabotSecret",
);

export const OrganizationDependabotSecretProvider = () =>
  Provider.succeed(OrganizationDependabotSecret, {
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
        return yield* new OrganizationDependabotSecretMissing({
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

export class OrganizationDependabotSecretMissing extends Data.TaggedError(
  "OrganizationDependabotSecretMissing",
)<{
  readonly organization: string;
  readonly secretName: string;
}> {
  override get message(): string {
    return `Dependabot organization secret ${this.secretName} in ${this.organization} is missing right after it was written`;
  }
}

const readSecret = Effect.fn(
  function* (props: OrganizationDependabotSecretProps) {
    const secret = yield* Dependabot.getOrgSecret({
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
  function* (props: OrganizationDependabotSecretProps, visibility: OrganizationVisibility) {
    const publicKey = yield* Dependabot.getOrgPublicKey({ org: props.organization });
    const encrypted = yield* Effect.tryPromise(() =>
      encryptValue(Redacted.value(props.value), publicKey.key),
    );
    yield* Dependabot.createOrUpdateOrgSecret({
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
  function* (props: OrganizationDependabotSecretProps, desired: number[]) {
    const scope = { org: props.organization, secret_name: props.name };
    const observed = yield* Stream.runCollect(
      Dependabot.listSelectedReposForOrgSecret.items({ ...scope, per_page: 100 }),
    );
    if (
      !sameRepositoryIds(
        observed.map((repo) => repo.id),
        desired,
      )
    ) {
      yield* Dependabot.setSelectedReposForOrgSecret({
        ...scope,
        selected_repository_ids: desired,
      });
    }
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

const deleteSecret = Effect.fn(
  function* (props: OrganizationDependabotSecretProps) {
    yield* Dependabot.deleteOrgSecret({
      org: props.organization,
      secret_name: props.name,
    }).pipe(Effect.catchTag("NotFound", () => Effect.void));
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);
