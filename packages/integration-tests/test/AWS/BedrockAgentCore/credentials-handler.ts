import { createHash } from "node:crypto";
import * as AgentCore from "@alchemy.run/aws/BedrockAgentCore";
import * as Cognito from "@alchemy.run/aws/Cognito";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Output from "alchemy/Output";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "credentials-handler.ts");

/** The key AgentCore Identity is given at deploy. It is not a secret of anything. */
export const TEST_API_KEY = "alchemy-test-broker-key-7f3a";

/** The scope the fixture's client may ask for. */
export const TEST_SCOPE = "broker/read";

export class AgentCoreCredentialsFunction extends Lambda.Function<Lambda.Function>()(
  "AgentCoreCredentialsFunction",
) {}

export default AgentCoreCredentialsFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const provider = yield* AgentCore.ApiKeyCredentialProvider("BrokerKey", {
      apiKey: Redacted.make(TEST_API_KEY),
    });
    const identity = yield* AgentCore.WorkloadIdentity("BrokerIdentity");
    const readKey = yield* AgentCore.GetResourceApiKey(provider, { as: identity });

    // An authorization server of the account's own: a Cognito user pool
    // whose client signs in with its own credentials.
    const pool = yield* Cognito.UserPool("BrokerPool", {});
    const api = yield* Cognito.ResourceServer("BrokerApi", {
      userPoolId: pool.userPoolId,
      identifier: "broker",
      scopes: [{ scopeName: "read", scopeDescription: "Read what the broker test reads." }],
    });
    const domain = yield* Cognito.UserPoolDomain("BrokerDomain", { userPoolId: pool.userPoolId });
    const client = yield* Cognito.UserPoolClient("BrokerClient", {
      userPoolId: pool.userPoolId,
      generateSecret: true,
      allowedOAuthFlows: ["client_credentials"],
      allowedOAuthScopes: [Output.interpolate`${api.identifier}/read`],
      allowedOAuthFlowsUserPoolClient: true,
    });
    const oauth = yield* AgentCore.OAuth2CredentialProvider("BrokerOauth", {
      credentialProviderVendor: "CustomOauth2",
      oauth2ProviderConfigInput: {
        customOauth2ProviderConfig: {
          // The pool's region is the first part of its id.
          oauthDiscovery: {
            discoveryUrl: Output.map(
              Output.all(pool.userPoolId, domain.domain),
              ([id]) =>
                `https://cognito-idp.${id.split("_")[0]}.amazonaws.com/${id}/.well-known/openid-configuration`,
            ),
          },
          clientId: Output.map(client.clientId, Redacted.value),
          clientSecret: client.clientSecret,
        },
      },
    });
    const getToken = yield* AgentCore.GetResourceOauth2Token(oauth, {
      as: identity,
      scopes: [TEST_SCOPE],
    });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        if (url.pathname === "/key") {
          // Answers with the key's hash, and with the typed tag when the read is refused.
          return yield* readKey().pipe(
            Effect.flatMap((key) =>
              Effect.sync(() => ({
                sha256: createHash("sha256").update(Redacted.value(key)).digest("hex"),
              })),
            ),
            Effect.catch((error) =>
              Effect.succeed({ error: error._tag, message: String(error.message ?? "") }),
            ),
            Effect.flatMap((body) => HttpServerResponse.json(body)),
          );
        }
        if (url.pathname === "/token") {
          // Answers with what the token says, never the token.
          return yield* getToken().pipe(
            Effect.flatMap((token) =>
              Effect.try(() => {
                const payload = Redacted.value(token).split(".")[1] ?? "";
                const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
                  scope?: string;
                  token_use?: string;
                  iss?: string;
                };
                return { scope: claims.scope, tokenUse: claims.token_use, issuer: claims.iss };
              }),
            ),
            Effect.catch((error) =>
              Effect.succeed({
                error: "_tag" in error ? error._tag : "Unknown",
                message: String(error.message ?? ""),
              }),
            ),
            Effect.flatMap((body) => HttpServerResponse.json(body)),
          );
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(AgentCore.GetResourceApiKeyHttp, AgentCore.GetResourceOauth2TokenHttp),
    ),
  ),
);
