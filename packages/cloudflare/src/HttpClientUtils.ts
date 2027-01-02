import { Credentials, fromApiToken } from "@distilled.cloud/cloudflare/Credentials";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type { HttpClient } from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

/**
 * Resolve credentials from a bound token's value and provide them (plus the
 * fetch-based HTTP client) to a raw SDK operation.
 */
export const authorizeWith =
  <TE = never, TR = never>(token: { value: Effect.Effect<Redacted.Redacted<string>, TE, TR> }) =>
  <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient>,
  ): Effect.Effect<A, E | TE, RuntimeContext | TR> =>
    token.value.pipe(
      Effect.flatMap((value) =>
        eff.pipe(
          Effect.provide(
            fromApiToken({ apiToken: value }).pipe(
              Layer.orDie,
              Layer.provideMerge(FetchHttpClient.layer),
            ),
          ),
        ),
      ),
    );

/**
 * Secrets Store reads from a Worker or Durable Object fail transiently
 * ("Secrets Worker: Failed to fetch secret"); retry briefly before failing
 * the request.
 */
export const retrySecretRead = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  read.pipe(
    Effect.retry({
      schedule: Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(3)]),
    }),
  );
