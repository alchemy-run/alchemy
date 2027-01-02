import * as Auth0 from "@alchemy.run/auth0";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * The second version of `effect-credentials-exchange.ts`: the same Action
 * with new code and a new secret value, so a redeploy updates it in place.
 */
export default class EffectClaims extends Auth0.Action<EffectClaims>()(
  "EffectClaims",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
    env: { GREETING: "bonjour" },
  },
  Effect.gen(function* () {
    const computed = yield* Effect.succeed(6).pipe(Effect.map((n) => n * 7));
    return {
      onExecuteCredentialsExchange: (
        _event: Auth0.CredentialsExchangeEvent,
        api: Auth0.CredentialsExchangeApi,
      ) =>
        Effect.gen(function* () {
          const greeting = yield* Config.String("GREETING");
          api.accessToken.setCustomClaim("https://alchemy.test/greeting", greeting);
          api.accessToken.setCustomClaim("https://alchemy.test/computed", computed);
          api.accessToken.setCustomClaim("https://alchemy.test/version", 2);
        }),
    };
  }),
) {}
