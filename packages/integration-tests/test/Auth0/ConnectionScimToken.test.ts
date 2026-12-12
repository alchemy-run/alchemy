import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { auth0Api } from "./limit.ts";
import { oidcConnection } from "./oidc.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:connectionscimtoken", "live"];

/** IDs of the connection's SCIM tokens, as Auth0 lists them. */
const tokenIdsOf = (connectionId: string) =>
  auth0.getScimTokens({ id: connectionId }).pipe(
    Effect.map((tokens) => tokens.map((token) => token.token_id).sort()),
    Effect.catchTag("ScimConfigurationNotFound", () => Effect.succeed([] as string[])),
  );

/**
 * The HTTP status of a SCIM `GET /Users` call with the token, never the
 * token itself: 200 proves the stored value is the live token.
 */
const scimStatus = (endpoint: string, token: Redacted.Redacted<string> | undefined) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${endpoint}/Users?count=1`).pipe(
        HttpClientRequest.setHeader(
          "authorization",
          `Bearer ${token ? Redacted.value(token) : ""}`,
        ),
      ),
    );
    return response.status;
  }).pipe(Effect.provide(FetchHttpClient.layer));

const app = (props: Omit<Auth0.ConnectionScimTokenProps, "connectionId">) =>
  Effect.gen(function* () {
    const connection = yield* oidcConnection("Idp");
    const scim = yield* Auth0.ConnectionScimConfiguration("Scim", {
      connectionId: connection.connectionId,
    });
    const token = yield* Auth0.ConnectionScimToken("Token", {
      connectionId: scim.connectionId,
      ...props,
    });
    return { connection, scim, token };
  });

test.provider(
  "create a SCIM token, keep its value across deploys, replace it on new scopes, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(app({ scopes: ["get:users", "post:users"] }));
      const { connectionId } = first.connection;
      const { tokenId } = first.token;
      expect(tokenId.startsWith("tok_")).toBe(true);
      expect(Redacted.isRedacted(first.token.token)).toBe(true);
      expect(first.token.scopes).toEqual(["get:users", "post:users"]);
      expect(yield* tokenIdsOf(connectionId)).toEqual([tokenId]);
      expect(yield* scimStatus(first.scim.endpoint, first.token.token)).toEqual(200);

      // Redeploying unchanged keeps the token and its value.
      const same = yield* stack.deploy(app({ scopes: ["post:users", "get:users"] }));
      expect(same.token.tokenId).toEqual(tokenId);
      expect(Redacted.value(same.token.token!)).toEqual(Redacted.value(first.token.token!));

      // New scopes and a lifetime replace the token: a new one, the old one deleted.
      const second = yield* stack.deploy(app({ scopes: ["get:users"], tokenLifetime: 3600 }));
      expect(second.token.tokenId).not.toEqual(tokenId);
      expect(second.token.scopes).toEqual(["get:users"]);
      expect(second.token.validUntil).toBeDefined();
      expect(yield* tokenIdsOf(connectionId)).toEqual([second.token.tokenId]);

      // Defaults: Auth0's scopes, no expiry.
      const third = yield* stack.deploy(app({}));
      expect(third.token.scopes.length).toBeGreaterThan(0);
      expect(third.token.validUntil).toBeUndefined();

      const provider = yield* Provider.findProvider(Auth0.ConnectionScimToken);
      const listed = yield* provider.list();
      expect(listed.map((token) => token.tokenId)).toContain(third.token.tokenId);
      expect(listed.every((token) => token.token === undefined)).toBe(true);

      yield* stack.destroy();
      const gone = yield* auth0.getConnection({ id: connectionId }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
