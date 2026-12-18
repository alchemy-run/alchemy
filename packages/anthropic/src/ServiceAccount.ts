import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import { isGeneratedName, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface ServiceAccountProps {
  /**
   * The service account's name, unique in the organization. If omitted, a
   * unique name is generated from the stack, stage and logical ID. The API
   * cannot rename a service account: changing it replaces the account.
   */
  name?: string;
  /** What the service account is for. */
  description?: string;
  /**
   * The role the account holds in the organization. `developer` reaches
   * only the workspaces it is added to; `admin` reaches all of them.
   * @default "developer"
   */
  organizationRole?: "developer" | "admin";
}

export interface ServiceAccountAttributes {
  /** The service account's id (`svac_…`). */
  serviceAccountId: string;
  /** The service account's name. */
  name: string;
  /** The role the account holds in the organization. */
  organizationRole: string;
  /** When the account was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link ServiceAccount.lookup}: find an account this stack doesn't manage. */
export interface ServiceAccountLookup {
  /** The service account's id (`svac_…`). */
  serviceAccountId: string;
}

export interface ServiceAccount extends Resource<
  "Anthropic.ServiceAccount",
  ServiceAccountProps,
  ServiceAccountAttributes,
  never,
  Providers,
  ServiceAccountLookup
> {}

/**
 * A service account: an identity for a workload rather than a person. A
 * CI job, a server or a Lambda function exchanges a token its own platform
 * signs for a short-lived Claude API token that acts as the service
 * account, so no long-lived API key is stored anywhere.
 *
 * A service account does nothing alone. Add it to the workspaces it works
 * in with {@link ServiceAccountWorkspaceMember}, and say which workloads
 * may act as it with a {@link FederationIssuer} and a {@link FederationRule}.
 *
 * Managing service accounts takes an OAuth access token with the
 * `org:admin` scope (`authToken` in the Anthropic profile, or
 * `ANTHROPIC_AUTH_TOKEN`). The API refuses an API key or an Admin API key.
 *
 * Destroying the resource archives the account: the API has no delete.
 * @see https://platform.claude.com/docs/en/manage-claude/workload-identity-federation
 *
 * ### Creating a Service Account
 * **Example:** An identity for the deploy pipeline
 * ```typescript
 * const deployer = yield* Anthropic.ServiceAccount("Deployer", {
 *   description: "GitHub Actions deploys of the agents repository",
 * });
 * ```
 *
 * ### Giving it a workspace
 * **Example:** A developer in the production workspace
 * ```typescript
 * yield* Anthropic.ServiceAccountWorkspaceMember("DeployerInProduction", {
 *   workspace: production.workspaceId,
 *   serviceAccount: deployer.serviceAccountId,
 *   role: "workspace_developer",
 * });
 * ```
 *
 * @resource
 * @product Workload Identity
 */
export const ServiceAccount = Resource<ServiceAccount>("Anthropic.ServiceAccount");

const toAttributes = (account: organizations.ServiceAccount): ServiceAccountAttributes => ({
  serviceAccountId: account.id,
  name: account.name,
  organizationRole: account.organization_role,
  createdAt: account.created_at,
});

/** An active service account by id; `undefined` when it is missing or archived. */
const observeAccount = (serviceAccountId: string) =>
  organizations.getServiceAccount({ service_account_id: serviceAccountId }).pipe(
    Effect.map((account): organizations.ServiceAccount | undefined =>
      account.archived_at === null ? account : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asOAuth,
  );

const findByName = (name: string) =>
  organizations.listServiceAccounts.items({}).pipe(
    Stream.filter((account) => account.name === name && account.archived_at === null),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

export const ServiceAccountProvider = () =>
  Provider.effect(
    ServiceAccount,
    Effect.gen(function* () {
      return {
        stables: ["serviceAccountId", "name", "createdAt"],
        diff: Effect.fn(function* ({ id, news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          // The API has no rename.
          if ((yield* physicalName(id, news.name)) !== output.name) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ serviceAccountId }) {
          const account = yield* observeAccount(serviceAccountId);
          return account === undefined ? undefined : toAttributes(account);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const account =
            output !== undefined
              ? yield* observeAccount(output.serviceAccountId)
              : yield* findByName(name);
          if (account === undefined) return undefined;
          const attrs = toAttributes(account);
          // A service account has no metadata to stamp: one this stack has
          // no record of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);
          const role = news.organizationRole ?? "developer";

          // Observe — the id in state, else the active account of this name.
          let account =
            output !== undefined
              ? yield* observeAccount(output.serviceAccountId)
              : yield* findByName(name);

          // Ensure
          if (account === undefined) {
            yield* session.note(`Creating service account ${name}...`);
            account = yield* organizations
              .createServiceAccount({
                name,
                description: news.description,
                organization_role: role,
              })
              .pipe(asOAuth);
          }

          // Sync — description and role, against what the API reports.
          if (
            (account.description ?? undefined) !== news.description ||
            account.organization_role !== role
          ) {
            account = yield* organizations
              .updateServiceAccount({
                service_account_id: account.id,
                description: news.description ?? null,
                organization_role: role,
              })
              .pipe(asOAuth);
          }
          return toAttributes(account);
        }),
        // The API has no delete: archiving is as far as an account goes.
        delete: Effect.fn(function* ({ output }) {
          const account = yield* observeAccount(output.serviceAccountId);
          if (account === undefined) return;
          yield* organizations
            .archiveServiceAccount({ service_account_id: output.serviceAccountId })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(organizations.listServiceAccounts.items({})).pipe(
            asOAuth,
          );
          return Array.from(all)
            .filter((account) => account.archived_at === null && isGeneratedName(account.name))
            .map(toAttributes);
        }),
      };
    }),
  );
