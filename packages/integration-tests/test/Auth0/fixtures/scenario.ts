import type * as Auth0 from "@alchemy.run/auth0";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";

/**
 * Batch binding tests: one Action hosts many bindings, and each test case
 * runs one scenario of them. A scenario runs when a client-credentials token
 * is minted for an application whose `client_metadata` names it under
 * {@link SCENARIO_KEY}; what it returns comes back as the
 * {@link RESULT_CLAIM} (JSON), a failure as the {@link ERROR_CLAIM}.
 *
 * One scenario per token keeps each run inside an Action's time limit.
 * Applications without the key (every other application of the tenant,
 * including the host's own, whose tokens the bindings request) return at
 * once, so the Action never recurses.
 */
export const SCENARIO_KEY = "bindings_scenario";
export const RESULT_CLAIM = "https://alchemy.test/result";
export const ERROR_CLAIM = "https://alchemy.test/error";

/**
 * A scenario: the bindings it calls and what it reports. It gets the event,
 * so it can name the runtime data it creates after the scenario's
 * application (`event.client.client_id`): the same on every retry, and
 * unique to the stage.
 */
export type Scenario<R> = (
  event: Auth0.CredentialsExchangeEvent,
) => Effect.Effect<Record<string, unknown>, unknown, R>;

/** The Action's `onExecuteCredentialsExchange`, dispatching on the scenario name. */
export const dispatch =
  <R>(scenarios: Record<string, Scenario<R>>) =>
  (event: Auth0.CredentialsExchangeEvent, api: Auth0.CredentialsExchangeApi) =>
    Effect.gen(function* () {
      const name = event.client.metadata?.[SCENARIO_KEY];
      if (typeof name !== "string") return;
      // Another batch's scenario: its own Action answers it.
      const scenario = scenarios[name];
      if (scenario === undefined) return;
      const result = yield* scenario(event);
      api.accessToken.setCustomClaim(RESULT_CLAIM, JSON.stringify(result));
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const error = Cause.squash(cause) as { _tag?: unknown; message?: unknown };
          api.accessToken.setCustomClaim(
            ERROR_CLAIM,
            `${String(error?._tag ?? "Error")}: ${String(error?.message ?? error)}`.slice(0, 500),
          );
        }),
      ),
    );
