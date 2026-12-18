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
  redact,
} from "./internal.ts";

export interface ApiKeyCredentialProviderProps {
  /**
   * Name of the credential provider. Must match `[a-zA-Z0-9\-_]{1,128}`.
   * If omitted, a deterministic physical name is generated. Changing it
   * replaces the provider.
   */
  name?: string;
  /**
   * The API key AgentCore Identity keeps. It is stored in a secret the
   * service manages, and is handed only to what the provider is named on:
   * a gateway target, or a runtime that asks for it with its workload
   * identity.
   */
  apiKey: string | Redacted.Redacted<string>;
  /**
   * Tags to apply to the credential provider.
   */
  tags?: Record<string, string>;
}

export interface ApiKeyCredentialProvider extends Resource<
  "AWS.BedrockAgentCore.ApiKeyCredentialProvider",
  ApiKeyCredentialProviderProps,
  {
    /**
     * Name of the credential provider.
     */
    name: string;
    /**
     * The ARN of the credential provider, which a gateway target's
     * `apiKeyCredentialProvider.providerArn` takes.
     */
    credentialProviderArn: string;
    /**
     * The ARN of the Secrets Manager secret the service keeps the key in.
     */
    apiKeySecretArn: string;
    /**
     * A SHA-256 of the key last stored, so a changed key is stored again.
     * The service never gives the key back.
     */
    apiKeyHash: string | undefined;
  },
  never,
  undefined,
  ApiKeyCredentialProviderLookup
> {}

/**
 * Props for {@link ApiKeyCredentialProvider.lookup}: find a credential
 * provider this stack doesn't manage, in the ambient account and region.
 */
export interface ApiKeyCredentialProviderLookup {
  /** The name of the existing credential provider. */
  name: string;
}

/**
 * An API key kept by Amazon Bedrock AgentCore Identity.
 *
 * The key is stored once, at deploy, in a secret the service manages. What
 * uses it never holds it: a gateway target names the provider and the
 * gateway adds the key to each request it forwards, so an agent that calls
 * the gateway with its own IAM role reaches the API without the key ever
 * entering its sandbox.
 *
 * ### Keeping a key
 * **Example:** A key from the deploy's configuration
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 * import * as Config from "effect/Config";
 *
 * const linearKey = yield* AWS.BedrockAgentCore.ApiKeyCredentialProvider("LinearKey", {
 *   apiKey: yield* Config.Redacted("LINEAR_API_KEY"),
 * });
 * ```
 *
 * ### Using a key from a gateway
 * **Example:** An MCP server the gateway signs in to
 * ```typescript
 * const target = yield* AWS.BedrockAgentCore.GatewayTarget("Linear", {
 *   gatewayId: gateway.gatewayId,
 *   targetConfiguration: { mcp: { mcpServer: { endpoint: "https://mcp.linear.app/mcp" } } },
 *   credentialProviderConfigurations: [
 *     {
 *       credentialProviderType: "API_KEY",
 *       credentialProvider: {
 *         apiKeyCredentialProvider: {
 *           providerArn: linearKey.credentialProviderArn,
 *           credentialLocation: "HEADER",
 *           credentialParameterName: "Authorization",
 *           credentialPrefix: "Bearer",
 *         },
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const ApiKeyCredentialProvider = Resource<ApiKeyCredentialProvider>(
  "AWS.BedrockAgentCore.ApiKeyCredentialProvider",
);

export const ApiKeyCredentialProviderProvider = () =>
  Provider.effect(
    ApiKeyCredentialProvider,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<ApiKeyCredentialProviderProps, "name">,
      ) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (name: string) {
        return yield* control
          .getApiKeyCredentialProvider({ name })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const hashOf = (key: string | Redacted.Redacted<string>) =>
        Effect.sync(() =>
          createHash("sha256")
            .update(Redacted.isRedacted(key) ? Redacted.value(key) : key)
            .digest("hex"),
        );

      const toAttributes = (
        found: control.GetApiKeyCredentialProviderResponse,
        apiKeyHash: string | undefined,
      ) => ({
        name: found.name,
        credentialProviderArn: found.credentialProviderArn,
        apiKeySecretArn: found.apiKeySecretArn.secretArn,
        apiKeyHash,
      });

      return {
        stables: ["name", "credentialProviderArn"],

        list: () =>
          control.listApiKeyCredentialProviders.pages({}).pipe(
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
          if ((yield* hashOf(news.apiKey)) !== output?.apiKeyHash) {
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
          const attrs = toAttributes(found, output?.apiKeyHash);
          const tags = yield* readAgentCoreTags(found.credentialProviderArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const hash = yield* hashOf(props.apiKey);

          // 1. OBSERVE
          let found = yield* getOrUndefined(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          let stored = found !== undefined && output?.apiKeyHash === hash;
          if (found === undefined) {
            const created = yield* control
              .createApiKeyCredentialProvider({
                name,
                apiKey: redact(props.apiKey),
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
              message: `API key credential provider '${name}' was neither created nor found`,
            });
          }

          // 3. SYNC — the service never gives the key back, so a key that
          // is not known to be the one stored is stored again.
          if (!stored) {
            yield* control
              .updateApiKeyCredentialProvider({ name, apiKey: redact(props.apiKey) })
              .pipe(retryWhileConflict);
          }
          yield* syncAgentCoreTags(found.credentialProviderArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(found.credentialProviderArn);
          return toAttributes(found, hash);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteApiKeyCredentialProvider({ name: output.name })
            .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        }),
      };
    }),
  );
