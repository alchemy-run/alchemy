import { createHash } from "node:crypto";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  readAgentCoreTags,
  retryWhileConflict,
  syncAgentCoreTags,
} from "./internal.ts";

export interface OAuth2CredentialProviderProps {
  /**
   * Name of the credential provider. Must match `[a-zA-Z0-9\-_]{1,128}`.
   * If omitted, a deterministic physical name is generated. Changing it
   * replaces the provider.
   */
  name?: string;
  /**
   * Whose OAuth2 this is: `GoogleOauth2`, `GithubOauth2`, `SlackOauth2`,
   * `SalesforceOauth2`, `MicrosoftOauth2`, another vendor the service
   * knows, or `CustomOauth2` for any authorization server.
   */
  credentialProviderVendor: control.CredentialProviderVendorType;
  /**
   * The client the service signs in as, passed through to the AgentCore
   * API unchanged: the member for the vendor (`githubOauth2ProviderConfig`,
   * `customOauth2ProviderConfig`, …) with its client id and secret. The
   * secret is stored in a secret the service manages.
   */
  oauth2ProviderConfigInput: control.Oauth2ProviderConfigInput;
  /**
   * Tags to apply to the credential provider.
   */
  tags?: Record<string, string>;
}

export interface OAuth2CredentialProvider extends Resource<
  "AWS.BedrockAgentCore.OAuth2CredentialProvider",
  OAuth2CredentialProviderProps,
  {
    /**
     * Name of the credential provider.
     */
    name: string;
    /**
     * The ARN of the credential provider, which a gateway target's
     * `oauthCredentialProvider.providerArn` takes.
     */
    credentialProviderArn: string;
    /**
     * The ARN of the Secrets Manager secret the service keeps the client
     * secret in.
     */
    clientSecretArn: string;
    /**
     * Where the authorization server sends a person back to, for flows
     * that ask one to sign in. Register it with the OAuth2 client.
     */
    callbackUrl: string | undefined;
    /**
     * A SHA-256 of the configuration last stored, so a changed client or
     * secret is stored again. The service never gives the secret back.
     */
    configHash: string | undefined;
  },
  never,
  undefined,
  OAuth2CredentialProviderLookup
> {}

/**
 * Props for {@link OAuth2CredentialProvider.lookup}: find a credential
 * provider this stack doesn't manage, in the ambient account and region.
 */
export interface OAuth2CredentialProviderLookup {
  /** The name of the existing credential provider. */
  name: string;
}

/**
 * An OAuth2 client kept by Amazon Bedrock AgentCore Identity.
 *
 * The client secret is stored once, at deploy, in a secret the service
 * manages. The service does the token exchange itself, so what uses the
 * provider only ever gets a token for the scopes it asked for: a gateway
 * target names the provider and the gateway adds the token to each request
 * it forwards, and an agent that calls the gateway with its own IAM role
 * never holds the secret.
 *
 * ### Keeping a client
 * **Example:** A GitHub OAuth app
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 * import * as Config from "effect/Config";
 *
 * const github = yield* AWS.BedrockAgentCore.OAuth2CredentialProvider("GitHub", {
 *   credentialProviderVendor: "GithubOauth2",
 *   oauth2ProviderConfigInput: {
 *     githubOauth2ProviderConfig: {
 *       clientId: yield* Config.string("GITHUB_CLIENT_ID"),
 *       clientSecret: yield* Config.redacted("GITHUB_CLIENT_SECRET"),
 *     },
 *   },
 * });
 * ```
 *
 * **Example:** Any authorization server
 * ```typescript
 * const tickets = yield* AWS.BedrockAgentCore.OAuth2CredentialProvider("Tickets", {
 *   credentialProviderVendor: "CustomOauth2",
 *   oauth2ProviderConfigInput: {
 *     customOauth2ProviderConfig: {
 *       oauthDiscovery: { discoveryUrl: "https://auth.example.com/.well-known/openid-configuration" },
 *       clientId: yield* Config.string("TICKETS_CLIENT_ID"),
 *       clientSecret: yield* Config.redacted("TICKETS_CLIENT_SECRET"),
 *     },
 *   },
 * });
 * ```
 *
 * ### Using a client from a gateway
 * **Example:** An API the gateway gets a token for
 * ```typescript
 * const target = yield* AWS.BedrockAgentCore.GatewayTarget("Tickets", {
 *   gatewayId: gateway.gatewayId,
 *   targetConfiguration: { mcp: { mcpServer: { endpoint: "https://tickets.example.com/mcp" } } },
 *   credentialProviderConfigurations: [
 *     {
 *       credentialProviderType: "OAUTH",
 *       credentialProvider: {
 *         oauthCredentialProvider: {
 *           providerArn: tickets.credentialProviderArn,
 *           scopes: ["tickets:read"],
 *         },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const OAuth2CredentialProvider = Resource<OAuth2CredentialProvider>(
  "AWS.BedrockAgentCore.OAuth2CredentialProvider",
);

/** `value` with every secret in it in the clear, so a changed secret changes its hash. */
const revealed = (value: unknown): unknown =>
  Redacted.isRedacted(value)
    ? Redacted.value(value)
    : Array.isArray(value)
      ? value.map(revealed)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, each]) => [key, revealed(each)]),
          )
        : value;

export const OAuth2CredentialProviderProvider = () =>
  Provider.effect(
    OAuth2CredentialProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<OAuth2CredentialProviderProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (name: string) {
        return yield* control
          .getOauth2CredentialProvider({ name })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const hashOf = (
        props: Pick<
          OAuth2CredentialProviderProps,
          "credentialProviderVendor" | "oauth2ProviderConfigInput"
        >,
      ) =>
        Effect.sync(() =>
          createHash("sha256")
            .update(
              JSON.stringify(
                revealed([props.credentialProviderVendor, props.oauth2ProviderConfigInput]),
              ),
            )
            .digest("hex"),
        );

      const toAttributes = (
        found: control.GetOauth2CredentialProviderResponse,
        configHash: string | undefined,
      ) => ({
        name: found.name,
        credentialProviderArn: found.credentialProviderArn,
        clientSecretArn: found.clientSecretArn.secretArn,
        callbackUrl: found.callbackUrl,
        configHash,
      });

      return {
        stables: ["name", "credentialProviderArn"],

        list: () =>
          control.listOauth2CredentialProviders.pages({}).pipe(
            Stream.runCollect,
            Effect.flatMap((pages) =>
              Effect.forEach(
                Array.from(pages).flatMap((page) => page.credentialProviders ?? []),
                (each) => getOrUndefined(each.name),
                { concurrency: 5 },
              ),
            ),
            Effect.map((found) =>
              found.flatMap((each) => (each === undefined ? [] : [toAttributes(each, undefined)])),
            ),
          ),

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (news.name !== undefined && news.name !== name) {
            return { action: "replace" } as const;
          }
          if ((yield* hashOf(news)) !== output?.configHash) {
            return { action: "update" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ name }) {
          const found = yield* getOrUndefined(name);
          return found === undefined ? undefined : toAttributes(found, undefined);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const found = yield* getOrUndefined(output?.name ?? (yield* createName(id, olds ?? {})));
          if (found === undefined) return undefined;
          const attrs = toAttributes(found, output?.configHash);
          const tags = yield* readAgentCoreTags(found.credentialProviderArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const hash = yield* hashOf(props);

          // 1. OBSERVE
          let found = yield* getOrUndefined(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          let stored = found !== undefined && output?.configHash === hash;
          if (found === undefined) {
            const created = yield* control
              .createOauth2CredentialProvider({
                name,
                credentialProviderVendor: props.credentialProviderVendor,
                oauth2ProviderConfigInput: props.oauth2ProviderConfigInput,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            stored = created !== undefined;
            found = yield* getOrUndefined(name);
          }
          if (found === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `OAuth2 credential provider '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — the service never gives the secret back, so a
          // configuration that is not known to be the one stored is stored again.
          if (!stored) {
            yield* control
              .updateOauth2CredentialProvider({
                name,
                credentialProviderVendor: props.credentialProviderVendor,
                oauth2ProviderConfigInput: props.oauth2ProviderConfigInput,
              })
              .pipe(retryWhileConflict);
            found = (yield* getOrUndefined(name)) ?? found;
          }
          yield* syncAgentCoreTags(found.credentialProviderArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(found.credentialProviderArn);
          return toAttributes(found, hash);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteOauth2CredentialProvider({ name: output.name })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        }),
      };
    }),
  );
