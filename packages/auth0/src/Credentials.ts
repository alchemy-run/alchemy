import {
  Credentials,
  makeClientCredentials,
  type Config,
} from "@distilled.cloud/auth0/Credentials";
import type { TokenRequestFailed } from "@distilled.cloud/auth0/Errors";
import { lazyCredentials, orDieCredentialsUnavailable } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AUTH0_AUTH_PROVIDER_NAME, type Auth0ResolvedCredentials } from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  fromClientCredentials,
  fromToken,
} from "@distilled.cloud/auth0/Credentials";

/**
 * Build a `Credentials` layer from the Auth0 AuthProvider of the selected
 * Alchemy profile (or `AUTH0_DOMAIN` / `AUTH0_CLIENT_ID` /
 * `AUTH0_CLIENT_SECRET` in the environment). Nothing is read when the layer
 * is built: on first use the client ID and secret are resolved and
 * exchanged for a Management API token, which is cached and refreshed
 * before it expires.
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const resolve = yield* lazyCredentials<Auth0ResolvedCredentials>()(
        AUTH0_AUTH_PROVIDER_NAME,
        (creds) => creds,
      );
      const client = yield* HttpClient.HttpClient;
      // `lazyCredentials` keeps the resolved credentials once they resolve,
      // so they are the same object on every later call: one token cache
      // serves them. A new object (a failed resolution retried) gets a new one.
      let kept:
        | {
            readonly creds: Auth0ResolvedCredentials;
            readonly token: Effect.Effect<Config, TokenRequestFailed>;
          }
        | undefined;
      const tokenFor = (creds: Auth0ResolvedCredentials) =>
        kept?.creds === creds
          ? Effect.succeed(kept.token)
          : makeClientCredentials({
              domain: creds.domain,
              clientId: creds.clientId,
              clientSecret: creds.clientSecret,
            }).pipe(
              Effect.provideService(HttpClient.HttpClient, client),
              Effect.tap((token) =>
                Effect.sync(() => {
                  kept = { creds, token };
                }),
              ),
            );
      // A credential that can't be resolved, or a domain that is not a host
      // name, dies as `CredentialsUnavailable`, which the engine reports as
      // `CredentialsRequired`. A refused token exchange stays a typed
      // `TokenRequestFailed`.
      return resolve.pipe(
        Effect.orDie,
        Effect.flatMap((creds) =>
          tokenFor(creds).pipe(orDieCredentialsUnavailable(AUTH0_AUTH_PROVIDER_NAME)),
        ),
        Effect.flatten,
      );
    }),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from
 * outside wins, otherwise {@link fromAuthProvider}. Deploy with other
 * credentials with `Auth0.providers().pipe(Layer.provide(credentials))`.
 */
export const providedOrDefault = () =>
  // A fresh layer per call: layers are memoized by identity, so a shared
  // instance built once with nothing provided would shadow a provided one.
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
