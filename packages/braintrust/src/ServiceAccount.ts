import { Credentials } from "@distilled.cloud/braintrust/Credentials";
import * as organizationsApi from "@distilled.cloud/braintrust/organizations";
import * as serviceTokensApi from "@distilled.cloud/braintrust/service_tokens";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { braintrustName, isGeneratedName, strays } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface ServiceAccountProps {
  /**
   * Service account name. Names don't have to be unique. If omitted, a name
   * is generated from the stack, stage and logical ID. Changing it replaces
   * the service account and revokes its tokens.
   */
  name?: string;
}

export interface ServiceAccountAttributes {
  /** User id of the service account, used in groups and ACLs. */
  serviceAccountId: string;
  /** Service account name. */
  name: string;
  /** The service account's email, as Braintrust names it. Not routable. */
  email: string | undefined;
}

export type ServiceAccount = Resource<
  "Braintrust.ServiceAccount",
  ServiceAccountProps,
  ServiceAccountAttributes,
  never,
  Providers
>;

/**
 * A Braintrust service account: a non-human member of the organization
 * that holds service tokens. Give it access with a `Braintrust.Group` or a
 * `Braintrust.Acl`, and create its tokens with `Braintrust.ServiceToken`.
 * See [Service tokens](https://www.braintrust.dev/docs/guides/access-control#service-tokens).
 *
 * Braintrust's API can create and remove a service account but can't read
 * one back: Alchemy's state is the only record of it. A service account
 * removed outside Alchemy is only noticed when something uses it, and there
 * is no lookup.
 *
 * When the deployer signs in with a service token, Alchemy creates each
 * account with a token named `created-by-alchemy` that expires at once. The
 * token list names its account, so a deploy interrupted after the create
 * finds that account instead of making another, and `alchemy unsafe nuke`
 * finds the accounts a lost state leaked. A user API key can't mint that
 * token, so accounts it creates can't be found again.
 *
 * :::caution
 * Changing `name` replaces the service account. Removing it revokes all of
 * its tokens and drops it from its groups.
 * :::
 *
 * ### Creating a Service Account
 * **Example:** A service account with a token for CI
 * ```typescript
 * const ci = yield* Braintrust.ServiceAccount("CI", {});
 * const token = yield* Braintrust.ServiceToken("CIToken", {
 *   serviceAccountId: ci.serviceAccountId,
 *   expiresInSeconds: 90 * 24 * 60 * 60,
 * });
 * ```
 *
 * ### Giving it access
 * **Example:** Let the service account write to one project
 * ```typescript
 * const project = yield* Braintrust.Project("Support", {});
 * const ci = yield* Braintrust.ServiceAccount("CI", {});
 * yield* Braintrust.Acl("CiWritesSupport", {
 *   objectType: "project",
 *   objectId: project.projectId,
 *   userId: ci.serviceAccountId,
 *   permission: "update",
 * });
 * ```
 *
 * @resource
 * @product Access control
 */
export const ServiceAccount = Resource<ServiceAccount>("Braintrust.ServiceAccount");

/** Braintrust answered a service account create without the new account. */
export class ServiceAccountNotCreated extends Data.TaggedError("ServiceAccountNotCreated")<{
  accountName: string;
}> {
  override get message() {
    return `Braintrust did not return the new service account ${this.accountName}`;
  }
}

// No API reads or lists service accounts (`GET /v1/service_account` answers
// 404 "not available through the public REST API"), but the service token
// list names each token's account, and removing an account drops its tokens.
// So an account is created with a token that expires at once, under this
// name: it lists the account, so a deploy whose create reply was lost can
// find what it made.
const MARKER_TOKEN = "created-by-alchemy";

interface MarkedAccount {
  id: string;
  name: string;
  email: string | undefined;
  created: string | undefined;
}

const markedAccounts = Stream.runCollect(serviceTokensApi.listServiceTokens.items({})).pipe(
  Effect.map((tokens) =>
    tokens.flatMap((token): MarkedAccount[] =>
      token.name === MARKER_TOKEN && token.service_account_id && token.service_account_name
        ? [
            {
              id: token.service_account_id,
              name: token.service_account_name,
              email: token.service_account_email ?? undefined,
              created: token.created ?? undefined,
            },
          ]
        : [],
    ),
  ),
);

// Braintrust mints the marker only for a service token deployer, not a user
// API key, so an account a user key creates can't be found again.
const deployerMarks = Effect.gen(function* () {
  const { apiKey } = yield* yield* Credentials;
  return reveal(apiKey).startsWith("bt-st-");
});

const toAttributes = (account: MarkedAccount): ServiceAccountAttributes => ({
  serviceAccountId: account.id,
  name: account.name,
  email: account.email,
});

// Holds no grants, unlike an IAM role that carries its bindings' policies:
// the account can't be read back, so a host's grants are a separate resource
// (`internal/HostGrants.ts`) and a deploy whose grant fails never loses it.
export const ServiceAccountProvider = () =>
  Provider.effect(
    ServiceAccount,
    Effect.gen(function* () {
      return {
        stables: ["serviceAccountId"],
        diff: Effect.fn(function* ({ id, news, olds }) {
          // A name that resolves only at apply may differ, and apply doesn't
          // diff again: `reconcile` would keep the old account under it.
          if (!isResolved(news)) return { action: "replace" } as const;
          const name = yield* braintrustName(id, news.name);
          const oldName = yield* braintrustName(id, olds.name);
          if (name !== oldName) return { action: "replace" } as const;
        }),
        // An account that exists may have no token, so its absence from the
        // token list proves nothing, and `GET /v1/user/{id}` answers 403 "or
        // the user does not exist" for one that exists. The cached attributes
        // are the only observation there is.
        read: Effect.fn(function* ({ output }) {
          return output;
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          // Observe — the cached id is all there is (see `read`); `diff`
          // replaces the account when its name changes.
          if (output) return output;

          const name = yield* braintrustName(id, news.name);
          const generated = news.name === undefined;
          const marks = yield* deployerMarks;
          const named = markedAccounts.pipe(
            Effect.map((accounts) => accounts.filter((account) => account.name === name)),
          );

          // A generated name is this resource's alone, so an account marked
          // under it is one an earlier deploy made before losing the reply.
          const since = yield* Clock.currentTimeMillis;
          const found = marks && generated ? yield* named : [];
          let account = found[0];
          if (!account) {
            // Ensure — every create makes a new account, even for a name in use.
            yield* session.note(`Creating service account ${name}...`);
            const result = yield* organizationsApi.updateOrganizationMembers({
              invite_users: {
                service_accounts: [
                  marks
                    ? { name, token_name: MARKER_TOKEN, token_expires_in_seconds: 1 }
                    : { name },
                ],
              },
            });
            const added = result.added_users?.[0];
            if (!added) return yield* new ServiceAccountNotCreated({ accountName: name });
            account = { id: added.id, name, email: added.email ?? undefined, created: undefined };
          }

          // A retried create whose reply was lost makes a second account;
          // remove every marked account under the name but the one kept.
          if (marks) {
            const extra = strays(found[0] ? found : yield* named, account.id, { generated, since });
            if (extra.length > 0) {
              yield* organizationsApi.updateOrganizationMembers({
                remove_users: { ids: extra.map((stray) => stray.id) },
              });
            }
          }
          return toAttributes(account);
        }),
        delete: Effect.fn(function* ({ output }) {
          // Removing an account that is already gone succeeds.
          yield* organizationsApi.updateOrganizationMembers({
            remove_users: { ids: [output.serviceAccountId] },
          });
        }),
        // Only accounts with a generated name and a marker, so
        // `alchemy unsafe nuke` never removes one made by hand.
        list: Effect.fn(function* () {
          if (!(yield* deployerMarks)) return [];
          const accounts = yield* markedAccounts;
          return accounts.filter((account) => isGeneratedName(account.name)).map(toAttributes);
        }),
      };
    }),
  );
