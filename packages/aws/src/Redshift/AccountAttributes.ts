import type { Credentials } from "@distilled.cloud/aws/Credentials";
import * as redshift from "@distilled.cloud/aws/redshift";
import type { Region } from "@distilled.cloud/aws/Region";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type { Providers } from "../Providers.ts";

/**
 * How Amazon Redshift handles the login of a trusted identity propagation
 * (TIP) user who federates through IAM.
 *
 * - `DEFAULT` keeps IAM role-based access and records the federated user's
 *   subject in the connection log.
 * - `FEDERATED` logs the federated user in as the database user with the
 *   same name, creating it when it doesn't exist.
 * - `FEDERATED_WITH_GROUPS` does the same, and also associates each identity
 *   provider group with the database role of the same name.
 */
export type IdentityFederationMode = "DEFAULT" | "FEDERATED" | "FEDERATED_WITH_GROUPS";

export interface AccountIdentityConfiguration {
  /**
   * How a federated user's login is handled.
   */
  identityFederation?: {
    /**
     * The identity federation mode.
     */
    mode: IdentityFederationMode;
  };
  /**
   * Which Amazon Redshift system-defined roles an identity provider group
   * can grant to a federated user under `FEDERATED_WITH_GROUPS`.
   */
  systemRolesFederation?: {
    /**
     * The system-defined role names, for example `sys:monitor`. An empty
     * list allows none.
     */
    roles: string[];
  };
}

export interface AccountAttributesProps {
  /**
   * The account-level identity configuration. Only the settings listed here
   * are managed; the others keep whatever value the account has.
   */
  identityConfiguration: AccountIdentityConfiguration;
}

/** The identity settings this resource can manage. */
export type ManagedIdentitySetting = "identityFederation" | "systemRolesFederation";

/** The identity configuration with every setting present, as the account reports it. */
export interface ObservedIdentityConfiguration {
  identityFederation: { mode: IdentityFederationMode };
  systemRolesFederation: { roles: string[] };
}

export interface AccountAttributes extends Resource<
  "AWS.Redshift.AccountAttributes",
  AccountAttributesProps,
  {
    /**
     * The account's identity configuration after reconciliation.
     */
    identityConfiguration: ObservedIdentityConfiguration;
    /**
     * The identity configuration observed before this stack first managed
     * it. Destroy restores it for every setting in `managed`.
     */
    priorIdentityConfiguration: ObservedIdentityConfiguration;
    /**
     * The settings this stack manages.
     */
    managed: ManagedIdentitySetting[];
  },
  never,
  Providers
> {}

/**
 * The account-level settings of Amazon Redshift in a Region. They are the
 * default for every provisioned cluster and Redshift Serverless namespace
 * in the Region that doesn't override them.
 *
 * These settings always exist, so this is not a discrete resource.
 * Deploying it changes only the settings named in the props, and destroying
 * it puts those settings back to what the account had before the stack
 * first managed them.
 *
 * ### Identity federation
 * **Example:** Log Federated Users in as Database Users
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const account = yield* AWS.Redshift.AccountAttributes("Account", {
 *   identityConfiguration: {
 *     identityFederation: { mode: "FEDERATED" },
 *   },
 * });
 * ```
 *
 * **Example:** Map Identity Provider Groups to Database Roles
 * ```typescript
 * const account = yield* AWS.Redshift.AccountAttributes("Account", {
 *   identityConfiguration: {
 *     identityFederation: { mode: "FEDERATED_WITH_GROUPS" },
 *     systemRolesFederation: { roles: ["sys:monitor"] },
 *   },
 * });
 * ```
 *
 * @resource
 */
export const AccountAttributes = Resource<AccountAttributes>("AWS.Redshift.AccountAttributes");

type Requirements = Credentials | Region | HttpClient.HttpClient;

const SETTINGS: ManagedIdentitySetting[] = ["identityFederation", "systemRolesFederation"];

const modeOf = (mode: redshift.IdentityFederationValue | undefined): IdentityFederationMode =>
  mode === "FEDERATED"
    ? "FEDERATED"
    : mode === "FEDERATED_WITH_GROUPS"
      ? "FEDERATED_WITH_GROUPS"
      : "DEFAULT";

const normalize = (
  configuration: redshift.AccountIdentityConfiguration | undefined,
): ObservedIdentityConfiguration => ({
  identityFederation: { mode: modeOf(configuration?.IdentityFederation?.Mode) },
  systemRolesFederation: {
    roles: [...(configuration?.SystemRolesFederation?.Roles ?? [])].sort(),
  },
});

const observe: Effect.Effect<
  ObservedIdentityConfiguration,
  redshift.DescribeAccountAttributesError,
  Requirements
> = redshift
  .describeAccountAttributes({})
  .pipe(Effect.map((r) => normalize(r.IdentityConfiguration)));

const sameRoles = (a: string[], b: string[]) =>
  [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * One idempotent convergence step shared by reconcile and delete-restore:
 * read the live configuration and send only the settings that differ from
 * `desired`. `ModifyAccountAttributes` leaves the settings a request omits
 * unchanged.
 */
const convergeTo = Effect.fn(function* (desired: AccountIdentityConfiguration) {
  const observed = yield* observe;
  const mode = desired.identityFederation?.mode;
  const roles = desired.systemRolesFederation?.roles;
  const modeChanged = mode !== undefined && mode !== observed.identityFederation.mode;
  const rolesChanged =
    roles !== undefined && !sameRoles(roles, observed.systemRolesFederation.roles);
  if (!modeChanged && !rolesChanged) return observed;
  const changed = yield* redshift.modifyAccountAttributes({
    IdentityConfiguration: {
      IdentityFederation: modeChanged ? { Mode: mode } : undefined,
      SystemRolesFederation: rolesChanged ? { Roles: roles } : undefined,
    },
  });
  return normalize(changed.IdentityConfiguration);
});

export const AccountAttributesProvider = () =>
  Provider.effect(
    AccountAttributes,
    Effect.gen(function* () {
      return AccountAttributes.Provider.of({
        // Account settings: deleting only restores the prior values, so
        // nuke must not change them.
        nuke: { singleton: true },
        stables: ["priorIdentityConfiguration"],
        // The settings are always present as account configuration, never
        // a discrete listable resource.
        list: () => Effect.succeed([]),
        read: Effect.fn(function* ({ output }) {
          const identityConfiguration = yield* observe;
          return {
            identityConfiguration,
            priorIdentityConfiguration: output?.priorIdentityConfiguration ?? identityConfiguration,
            managed: output?.managed ?? [],
          };
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Capture the configuration from before this stack managed it
          // exactly once, so destroy can restore it.
          const prior = output?.priorIdentityConfiguration ?? (yield* observe);
          const managed = SETTINGS.filter(
            (setting) => news.identityConfiguration[setting] !== undefined,
          );
          // A setting this stack managed and no longer lists goes back to
          // its prior value.
          const released = (output?.managed ?? []).filter((setting) => !managed.includes(setting));
          const identityConfiguration = yield* convergeTo({
            identityFederation: released.includes("identityFederation")
              ? prior.identityFederation
              : news.identityConfiguration.identityFederation,
            systemRolesFederation: released.includes("systemRolesFederation")
              ? prior.systemRolesFederation
              : news.identityConfiguration.systemRolesFederation,
          });
          yield* session.note(
            `identity federation ${identityConfiguration.identityFederation.mode}`,
          );
          return { identityConfiguration, priorIdentityConfiguration: prior, managed };
        }),
        delete: Effect.fn(function* ({ output, session }) {
          const prior = output.priorIdentityConfiguration;
          const restored = yield* convergeTo({
            identityFederation: output.managed.includes("identityFederation")
              ? prior.identityFederation
              : undefined,
            systemRolesFederation: output.managed.includes("systemRolesFederation")
              ? prior.systemRolesFederation
              : undefined,
          });
          yield* session.note(
            `identity federation restored to ${restored.identityFederation.mode}`,
          );
        }),
      });
    }),
  );
