import * as control from "@distilled.cloud/aws/credentialbroker-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  CredentialBrokerProvisioningFailed,
  fingerprint,
  isTransitional,
  readCredentialBrokerTags,
  type RedactedSecrets,
  retryWhileConflict,
  syncCredentialBrokerTags,
} from "./internal.ts";

/**
 * A key of a JSON secret in AWS Secrets Manager that you own. The broker
 * reads it on your behalf, and deleting the provider leaves it untouched.
 */
export type SecretReference = control.SecretReference;

/**
 * Configuration of an OAuth provider: the grant types it allows, the vendor
 * (GitHub, Google, Cognito, Microsoft, Atlassian, Okta, Slack, Salesforce,
 * LinkedIn or a custom authorization server) and its client credentials.
 * Client secrets are `Redacted`; otherwise it is passed to the Credential
 * Broker API unchanged.
 */
export type OAuthConfiguration = RedactedSecrets<control.OAuthCredentialProviderConfigurationInput>;

export interface CredentialProviderProps {
  /**
   * The id or ARN of the pool the provider belongs to. Changing it replaces
   * the provider.
   */
  credentialProviderPoolId: string;
  /**
   * Name of the provider. If omitted, a deterministic name is generated from
   * the app, stage and logical ID. Changing it renames the provider in place.
   */
  name?: string;
  /**
   * An API key for the broker to hold. The service stores it in a Secrets
   * Manager secret it creates, and deletes that secret with the provider.
   * Set exactly one of `apiKey`, `apiKeySecret` and `oauth`.
   */
  apiKey?: Redacted.Redacted<string>;
  /**
   * An API key held in a Secrets Manager secret you own. Set exactly one of
   * `apiKey`, `apiKeySecret` and `oauth`.
   */
  apiKeySecret?: SecretReference;
  /**
   * Makes this an OAuth provider. Set exactly one of `apiKey`, `apiKeySecret`
   * and `oauth`. An API key provider can't become an OAuth provider or the
   * reverse, so switching replaces the provider.
   */
  oauth?: OAuthConfiguration;
  /**
   * Tags to apply to the provider. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface CredentialProvider extends Resource<
  "AWS.CredentialBroker.CredentialProvider",
  CredentialProviderProps,
  {
    /**
     * The service-generated identifier of the provider.
     */
    credentialProviderId: string;
    /**
     * The ARN of the provider. Runtime bindings grant access on it.
     */
    credentialProviderArn: string;
    /**
     * The id of the pool the provider belongs to.
     */
    credentialProviderPoolId: string;
    /**
     * Name of the provider.
     */
    name: string;
    /**
     * `API_KEY` or `OAUTH`.
     */
    providerType: string;
    /**
     * Status of the provider, `READY` once a deploy returns.
     */
    status: string;
    /**
     * ARNs of the Secrets Manager secrets holding the provider's credentials
     * (its API key, or its OAuth client secrets): the ones the service
     * created for values you supplied, or yours for secret references. The
     * broker reads them with the caller's permissions, so runtime bindings
     * grant `secretsmanager:GetSecretValue` on them.
     */
    secretArns: string[];
    /**
     * The OAuth callback URLs the service reports for an OAuth provider.
     * Empty for an API key provider.
     */
    callbackUrls: string[];
  },
  never,
  Providers,
  CredentialProviderLookup
> {}

/**
 * Props for {@link CredentialProvider.lookup}: find a provider this stack
 * doesn't manage, in a pool in the ambient account and region.
 */
export type CredentialProviderLookup = {
  /** The id or ARN of the pool the provider belongs to. */
  credentialProviderPoolId: string;
} & (
  | {
      /** The id or ARN of the existing provider. */
      credentialProviderId: string;
    }
  | {
      /** The exact name of the existing provider. */
      name: string;
    }
);

/**
 * Raised when a credential provider doesn't set exactly one of `apiKey`,
 * `apiKeySecret` and `oauth`.
 */
export class CredentialProviderConfigurationInvalid extends Data.TaggedError(
  "CredentialProviderConfigurationInvalid",
)<{
  message: string;
}> {}

/**
 * An AWS Credential Broker credential provider: an API key or an OAuth client
 * the broker holds, so a workload asks the broker for a credential instead of
 * carrying the secret itself.
 *
 * Provisioning is asynchronous. A deploy waits for the provider to reach
 * `READY` and a destroy waits until it is gone. The API never returns
 * credential values, so a changed `apiKey` or client secret is detected by
 * comparing it with the one last deployed.
 *
 * ### API Key Providers
 * **Example:** An API key the broker stores
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const pool = yield* AWS.CredentialBroker.CredentialProviderPool("Credentials");
 *
 * const openai = yield* AWS.CredentialBroker.CredentialProvider("OpenAI", {
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   apiKey: Redacted.make("sk-..."),
 * });
 * ```
 *
 * **Example:** An API key in a secret you own
 * ```typescript
 * const secret = yield* AWS.SecretsManager.Secret("OpenAIKey", {
 *   secretString: Redacted.make(JSON.stringify({ apiKey: "sk-..." })),
 * });
 *
 * const openai = yield* AWS.CredentialBroker.CredentialProvider("OpenAI", {
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   apiKeySecret: { secretId: secret.secretArn, jsonKey: "apiKey" },
 * });
 * ```
 *
 * ### OAuth Providers
 * **Example:** Client credentials against a custom authorization server
 * ```typescript
 * const billing = yield* AWS.CredentialBroker.CredentialProvider("Billing", {
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   oauth: {
 *     allowedGrantTypes: ["CLIENT_CREDENTIALS"],
 *     vendorConfigurationInput: {
 *       customConfiguration: {
 *         oauthDiscovery: {
 *           discoveryUrl: "https://auth.example.com/.well-known/openid-configuration",
 *         },
 *         clientAuthenticationConfiguration: {
 *           clientId: "billing-service",
 *           clientSecret: { clientSecret: Redacted.make("...") },
 *         },
 *       },
 *     },
 *   },
 * });
 * ```
 *
 * **Example:** A GitHub app that end users consent to
 * ```typescript
 * const github = yield* AWS.CredentialBroker.CredentialProvider("GitHub", {
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   oauth: {
 *     allowedGrantTypes: ["AUTHORIZATION_CODE"],
 *     allowedSessionBindingUrls: ["https://app.example.com/oauth/complete"],
 *     vendorConfigurationInput: {
 *       githubConfiguration: {
 *         clientAuthenticationConfiguration: {
 *           clientId: "Iv1.0123456789abcdef",
 *           clientSecret: { clientSecret: Redacted.make("...") },
 *         },
 *       },
 *     },
 *   },
 * });
 * * ```
 *
 * ### Reading Credentials at Runtime
 * **Example:** Read the API key from a Lambda function
 * ```typescript
 * // init
 * const getApiKey = yield* AWS.CredentialBroker.GetApiKey(openai);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     // runtime
 *     const { apiKey } = yield* getApiKey();
 *     const response = yield* HttpClient.get("https://api.openai.com/v1/models", {
 *       headers: { authorization: `Bearer ${Redacted.value(apiKey)}` },
 *     });
 *     return HttpServerResponse.text(String(response.status));
 *   }).pipe(Effect.orDie),
 * };
 * ```
 *
 * ### Looking up an existing provider
 * `CredentialProvider.lookup` references a provider Alchemy doesn't manage,
 * found in its pool by id or by name. It is read during plan/deploy and never
 * created, updated or deleted.
 *
 * **Example:** Reference an existing provider
 * ```typescript
 * const existing = AWS.CredentialBroker.CredentialProvider.lookup({
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   name: "openai",
 * });
 * ```
 *
 * @resource
 */
export const CredentialProvider = Resource<CredentialProvider>(
  "AWS.CredentialBroker.CredentialProvider",
);

type ProviderKind = "API_KEY" | "OAUTH";

const kindOf = (props: Pick<CredentialProviderProps, "oauth">): ProviderKind =>
  props.oauth !== undefined ? "OAUTH" : "API_KEY";

/** The part of the props the API takes as `providerConfigurationInput`. */
const configurationOf = Effect.fn(function* (props: CredentialProviderProps) {
  const set = [props.apiKey, props.apiKeySecret, props.oauth].filter((v) => v !== undefined);
  if (set.length !== 1) {
    return yield* new CredentialProviderConfigurationInvalid({
      message: `a credential provider sets exactly one of 'apiKey', 'apiKeySecret' and 'oauth', got ${set.length}`,
    });
  }
  const configuration: control.CredentialProviderConfigurationInput =
    props.oauth !== undefined
      ? { oauthConfiguration: props.oauth }
      : {
          apiKeyConfiguration: {
            apiKeySecretInput:
              props.apiKey !== undefined
                ? { apiKey: props.apiKey }
                : { apiKeySecretReference: props.apiKeySecret! },
          },
        };
  return configuration;
});

/**
 * Every secret a provider's configuration reports: an API key's secret, and
 * the client secret of each client authentication configuration of an OAuth
 * vendor (its own, and a token-exchange requester's).
 */
const secretArnsOf = (configuration: unknown): string[] => {
  const arns = new Set<string>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if ((key === "apiKeySecretArn" || key === "clientSecretArn") && typeof item === "string") {
        arns.add(item);
      } else {
        visit(item);
      }
    }
  };
  visit(configuration);
  return [...arns].sort();
};

const sameSet = (a: readonly string[] | undefined, b: readonly string[]) =>
  a !== undefined && a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

export const CredentialProviderProvider = () =>
  Provider.effect(
    CredentialProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<CredentialProviderProps, "name">,
      ) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      const getProvider = Effect.fn(function* (
        credentialProviderPoolIdentifier: string,
        credentialProviderIdentifier: string,
      ) {
        return yield* control
          .getCredentialProvider({ credentialProviderPoolIdentifier, credentialProviderIdentifier })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      // `nameContains` is a substring filter, so match the exact name on top.
      // A pool that is gone has no providers.
      const findByName = Effect.fn(function* (
        credentialProviderPoolIdentifier: string,
        name: string,
      ) {
        const summary = yield* control.listCredentialProviders
          .items({ credentialProviderPoolIdentifier, nameContains: name })
          .pipe(
            Stream.filter((provider) => provider.name === name && provider.status !== "DELETING"),
            Stream.runHead,
            Effect.catchTag("ResourceNotFoundException", () => Effect.succeedNone),
          );
        return summary._tag === "Some"
          ? yield* getProvider(credentialProviderPoolIdentifier, summary.value.credentialProviderId)
          : undefined;
      });

      const waitForSettled = Effect.fn(function* (pool: string, credentialProviderId: string) {
        return yield* getProvider(pool, credentialProviderId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (provider) => provider === undefined || !isTransitional(provider.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (provider: control.GetCredentialProviderResponse) => ({
        credentialProviderId: provider.credentialProviderId,
        credentialProviderArn: provider.credentialProviderArn,
        credentialProviderPoolId: provider.credentialProviderPoolId,
        name: provider.name,
        providerType: provider.providerType as string,
        status: provider.status as string,
        secretArns: secretArnsOf(provider.providerConfiguration),
        callbackUrls: provider.providerConfiguration?.oauthConfiguration?.callbackUrls ?? [],
      });

      return CredentialProvider.Provider.of({
        stables: ["credentialProviderId", "credentialProviderArn", "credentialProviderPoolId"],

        list: () =>
          control.listCredentialProviderPools.items({}).pipe(
            Stream.flatMap((pool) =>
              control.listCredentialProviders
                .items({ credentialProviderPoolIdentifier: pool.credentialProviderPoolId })
                .pipe(
                  // A pool deleted while it is being listed has no providers.
                  Stream.catchTag("ResourceNotFoundException", () => Stream.empty),
                ),
            ),
            Stream.filter((provider) => provider.status !== "DELETING"),
            Stream.mapEffect((provider) =>
              getProvider(provider.credentialProviderPoolId, provider.credentialProviderId),
            ),
            Stream.runCollect,
            Effect.map((providers) =>
              Array.from(providers)
                .filter((provider) => provider !== undefined)
                .map(toAttributes),
            ),
          ),

        lookup: Effect.fn(function* (props) {
          const provider =
            "name" in props
              ? yield* findByName(props.credentialProviderPoolId, props.name)
              : yield* getProvider(props.credentialProviderPoolId, props.credentialProviderId);
          if (provider === undefined || provider.status === "DELETING") return undefined;
          return toAttributes(provider);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const pool = output?.credentialProviderPoolId ?? olds?.credentialProviderPoolId;
          if (pool === undefined) return undefined;
          const provider = output?.credentialProviderId
            ? yield* getProvider(pool, output.credentialProviderId)
            : yield* findByName(pool, yield* createName(id, olds ?? {}));
          if (provider === undefined || provider.status === "DELETING") return undefined;
          const attrs = toAttributes(provider);
          const tags = yield* readCredentialBrokerTags(provider.credentialProviderArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news) || olds === undefined) return undefined;
          // A provider lives in one pool and keeps its type for life.
          if (news.credentialProviderPoolId !== olds.credentialProviderPoolId) {
            return { action: "replace" } as const;
          }
          if (kindOf(news) !== kindOf(olds)) {
            return { action: "replace" } as const;
          }
        }),

        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const pool = news.credentialProviderPoolId;
          // An explicit name is the user's; a generated one is kept as first
          // generated, so a change to the generator never renames the provider.
          const name = news.name ?? output?.name ?? (yield* createName(id, news));
          const configuration = yield* configurationOf(news);
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // 1. Observe: the cloud is authoritative, `output` only caches the id.
          let provider = output?.credentialProviderId
            ? yield* getProvider(pool, output.credentialProviderId)
            : undefined;
          if (provider === undefined || provider.status === "DELETING") {
            provider = yield* findByName(pool, name);
          }

          // 2. Ensure: create if missing, and treat a name conflict as a race.
          let created = false;
          if (provider === undefined) {
            provider = yield* control
              .createCredentialProvider({
                credentialProviderPoolIdentifier: pool,
                name,
                providerConfigurationInput: configuration,
                tags: desiredTags,
              })
              .pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    created = true;
                  }),
                ),
                // The pool may still be settling a change of its own.
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => findByName(pool, name)),
              );
          }
          if (provider === undefined) {
            return yield* new CredentialBrokerProvisioningFailed({
              message: `credential provider '${name}' was neither created nor found`,
            });
          }

          const settle = Effect.fn(function* (credentialProviderId: string) {
            const settled = yield* waitForSettled(pool, credentialProviderId);
            if (settled === undefined || settled.status !== "READY") {
              return yield* new CredentialBrokerProvisioningFailed({
                message: `credential provider '${name}' is ${settled?.status ?? "gone"}${
                  settled?.statusReason ? `: ${settled.statusReason}` : ""
                }`,
              });
            }
            return settled;
          });
          provider = yield* settle(provider.credentialProviderId);

          // 3. Sync. Credential values are write-only, so the configuration
          // last deployed stands in for them: resend it when it changed, when
          // there is no record of it (an adopted provider), or when the parts
          // the API does report have drifted.
          const observedOAuth = provider.providerConfiguration?.oauthConfiguration;
          const drifted =
            news.oauth !== undefined &&
            ((news.oauth.allowedGrantTypes !== undefined &&
              !sameSet(observedOAuth?.allowedGrantTypes, news.oauth.allowedGrantTypes)) ||
              (news.oauth.allowedSessionBindingUrls !== undefined &&
                !sameSet(
                  observedOAuth?.allowedSessionBindingUrls ?? [],
                  news.oauth.allowedSessionBindingUrls,
                )));
          const configurationChanged =
            !created &&
            (drifted ||
              olds === undefined ||
              fingerprint(yield* configurationOf(olds)) !== fingerprint(configuration));
          if (configurationChanged || provider.name !== name) {
            yield* control
              .updateCredentialProvider({
                credentialProviderPoolIdentifier: pool,
                credentialProviderIdentifier: provider.credentialProviderId,
                name: provider.name === name ? undefined : name,
                providerConfigurationInput: configurationChanged ? configuration : undefined,
              })
              .pipe(retryWhileConflict);
            provider = yield* settle(provider.credentialProviderId);
          }

          yield* syncCredentialBrokerTags(provider.credentialProviderArn, desiredTags);

          // 4. Return what the provider is now.
          yield* session.note(provider.credentialProviderId);
          return toAttributes(provider);
        }),

        // Deletion is asynchronous. Wait until the provider is gone, so its
        // pool can be deleted and the same name created again right away.
        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteCredentialProvider({
              credentialProviderPoolIdentifier: output.credentialProviderPoolId,
              credentialProviderIdentifier: output.credentialProviderId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          yield* getProvider(output.credentialProviderPoolId, output.credentialProviderId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (provider) => provider === undefined,
              times: 30,
            }),
          );
        }),
      });
    }),
  );
