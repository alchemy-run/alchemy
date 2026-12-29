import * as Cognito from "@alchemy.run/aws/Cognito";
import * as CredentialBroker from "@alchemy.run/aws/CredentialBroker";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as Output from "alchemy/Output";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

/** The key the API key provider holds. A checked-in constant, not a real credential. */
export const FIXTURE_API_KEY = "alchemy-cb-fixture-api-key";

/** The scope the OAuth provider's client may request. */
export const FIXTURE_SCOPE_NAME = "read";

export class CredentialBrokerTestFunction extends Lambda.Function<CredentialBrokerTestFunction>()(
  "CredentialBrokerTestFunction",
) {}

export default CredentialBrokerTestFunction.make(
  { main: import.meta.url, functionUrl: true },
  Effect.gen(function* () {
    const pool = yield* CredentialBroker.CredentialProviderPool("Pool");

    const apiKeyProvider = yield* CredentialBroker.CredentialProvider("ApiKey", {
      credentialProviderPoolId: pool.credentialProviderPoolId,
      apiKey: Redacted.make(FIXTURE_API_KEY),
    });

    // A real authorization server for the OAuth provider: a Cognito user pool
    // whose app client may request one scope with the client-credentials grant.
    const userPool = yield* Cognito.UserPool("Users", {});
    const domain = yield* Cognito.UserPoolDomain("Domain", { userPoolId: userPool.userPoolId });
    const api = yield* Cognito.ResourceServer("Api", {
      userPoolId: userPool.userPoolId,
      scopes: [{ scopeName: FIXTURE_SCOPE_NAME, scopeDescription: "Read access" }],
    });
    const scope = Output.interpolate`${api.identifier}/${FIXTURE_SCOPE_NAME}`;
    const client = yield* Cognito.UserPoolClient("Machine", {
      userPoolId: userPool.userPoolId,
      generateSecret: true,
      allowedOAuthFlowsUserPoolClient: true,
      allowedOAuthFlows: ["client_credentials"],
      allowedOAuthScopes: [scope],
    });
    const oauthProvider = yield* CredentialBroker.CredentialProvider("OAuth", {
      credentialProviderPoolId: pool.credentialProviderPoolId,
      oauth: {
        allowedGrantTypes: ["CLIENT_CREDENTIALS"],
        vendorConfigurationInput: {
          cognitoConfiguration: {
            // The token endpoint lives on the user pool's domain.
            userPoolId: domain.userPoolId,
            clientAuthenticationConfiguration: {
              // The credential provider takes the app client ID as a plain string.
              clientId: client.clientId.pipe(Output.map(Redacted.value)),
              clientSecret: {
                clientSecret: client.clientSecret.as<Redacted.Redacted<string>>(),
              },
            },
          },
        },
      },
    });

    const getApiKey = yield* CredentialBroker.GetApiKey(apiKeyProvider);
    const getOAuthToken = yield* CredentialBroker.GetOAuthToken(oauthProvider);

    const apiKeyProviderArn = yield* apiKeyProvider.credentialProviderArn;
    const apiKeySecretArns = yield* apiKeyProvider.secretArns;
    const oauthProviderArn = yield* oauthProvider.credentialProviderArn;
    const oauthSecretArns = yield* oauthProvider.secretArns;
    // Not a binding: the function's role has no grant of its own for this.
    const getSecretValue = yield* secretsmanager.getSecretValue;
    const clientId = yield* client.clientId;
    const scopeValue = yield* scope;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = yield* Effect.sync(() => new URL(request.originalUrl));

        if (request.method === "GET" && url.pathname === "/info") {
          return yield* HttpServerResponse.json({
            apiKeyProviderArn: yield* apiKeyProviderArn,
            apiKeySecretArns: yield* apiKeySecretArns,
            oauthProviderArn: yield* oauthProviderArn,
            oauthSecretArns: yield* oauthSecretArns,
            clientId: yield* clientId,
            scope: yield* scopeValue,
          });
        }

        // The grant on a provider's secret is for the broker's calls only.
        if (request.method === "GET" && url.pathname === "/secret-denied") {
          const [SecretId] = yield* apiKeySecretArns;
          const tag = yield* getSecretValue({ SecretId: SecretId! }).pipe(
            Effect.as("Allowed"),
            Effect.catchTag("AccessDeniedException", (error) => Effect.succeed(error._tag)),
          );
          return yield* HttpServerResponse.json({ tag });
        }

        // The data-plane routes report a typed failure as a 409 body, so the
        // test sees the tag instead of an opaque 500.
        if (request.method === "GET" && url.pathname === "/api-key") {
          const result = yield* Effect.result(getApiKey());
          if (Result.isFailure(result)) {
            return yield* HttpServerResponse.json(
              { error: result.failure._tag, message: result.failure.message },
              { status: 409 },
            );
          }
          return yield* HttpServerResponse.json({
            redacted: Redacted.isRedacted(result.success.apiKey),
            apiKey: Redacted.value(result.success.apiKey),
          });
        }

        if (request.method === "GET" && url.pathname === "/oauth-token") {
          const result = yield* Effect.result(
            getOAuthToken({
              grantType: "CLIENT_CREDENTIALS",
              scopes: [yield* scopeValue],
              forceAuthentication: url.searchParams.get("force") === "true",
            }),
          );
          if (Result.isFailure(result)) {
            return yield* HttpServerResponse.json(
              { error: result.failure._tag, message: result.failure.message },
              { status: 409 },
            );
          }
          const { accessToken, expiresAt } = result.success;
          return yield* HttpServerResponse.json({
            redacted: accessToken !== undefined && Redacted.isRedacted(accessToken),
            accessToken: reveal(accessToken),
            expiresAt: expiresAt?.toISOString(),
          });
        }

        return HttpServerResponse.text("Not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(CredentialBroker.GetApiKeyHttp, CredentialBroker.GetOAuthTokenHttp),
    ),
  ),
);
