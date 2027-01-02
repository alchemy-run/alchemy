import * as Auth0 from "@alchemy.run/auth0";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * An effectful Auth0 Action on the credentials-exchange trigger. Init runs
 * once per Action instance and computes a value; the handler runs on every
 * client-credentials token request, reads the `GREETING` secret through
 * `Config` and adds both as claims.
 */
export default class EffectClaims extends Auth0.Action<EffectClaims>()(
  "EffectClaims",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
    env: { GREETING: "hello" },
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
        }),
    };
  }),
) {}
