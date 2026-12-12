import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Auth0Bindings from "./Auth0Bindings.ts";
import { makeVerifier } from "./internal/AuthenticationApi.ts";
import type { ResourceServer } from "./ResourceServer.ts";
import { VerifyAccessToken, type VerifyAccessTokenOptions } from "./VerifyAccessToken.ts";

/**
 * {@link VerifyAccessToken} with WebCrypto against the tenant's JWKS
 * (`GET /.well-known/jwks.json`). The host gets only `AUTH0_DOMAIN`.
 */
export const VerifyAccessTokenHttp = Layer.effect(
  VerifyAccessToken,
  Effect.gen(function* () {
    const bind = yield* Auth0Bindings.Bind;
    return Effect.fn(function* (
      resourceServer: ResourceServer,
      options?: VerifyAccessTokenOptions,
    ) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`Auth0.VerifyAccessToken(${resourceServer})`({ tenantDomain: true });
      }
      const verify = yield* makeVerifier({
        audience: yield* resourceServer.identifier,
        issuer: options?.issuer,
        clockToleranceSeconds: options?.clockToleranceSeconds ?? 5,
      });
      return Effect.fn(`Auth0.VerifyAccessToken(${resourceServer.LogicalId})`)(function* (
        token: string,
      ) {
        return yield* verify(token);
      });
    });
  }),
);
