import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Auth0Bindings from "./Auth0Bindings.ts";
import { GetAccessToken, type GetAccessTokenOptions } from "./GetAccessToken.ts";
import { makeAccessTokenSource } from "./internal/AuthenticationApi.ts";
import type { ResourceServer } from "./ResourceServer.ts";

/**
 * {@link GetAccessToken} over the Authentication API (`POST /oauth/token`,
 * `grant_type=client_credentials`), with the host's own Machine to Machine
 * application and a client grant from it to the bound API.
 */
export const GetAccessTokenHttp = Layer.effect(
  GetAccessToken,
  Effect.gen(function* () {
    const bind = yield* Auth0Bindings.Bind;
    return Effect.fn(function* (resourceServer: ResourceServer, options?: GetAccessTokenOptions) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Auth0.GetAccessToken(${resourceServer})`({
          apiGrants: [{ api: resourceServer, scopes: [...(options?.scopes ?? [])] }],
        });
      }
      const audience = yield* resourceServer.identifier;
      const token = yield* makeAccessTokenSource(audience);
      return Effect.fn(`Auth0.GetAccessToken(${resourceServer.LogicalId})`)(function* () {
        return yield* token;
      });
    });
  }),
);
