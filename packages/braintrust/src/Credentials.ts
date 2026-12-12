import { Credentials, validateCredentials } from "@distilled.cloud/braintrust/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  BRAINTRUST_AUTH_PROVIDER_NAME,
  type BraintrustResolvedCredentials,
} from "./AuthProvider.ts";

export {
  Credentials,
  CredentialsFromEnv,
  DEFAULT_API_BASE_URL,
  fromApiKey,
} from "@distilled.cloud/braintrust/Credentials";

/**
 * Build a `Credentials` layer that resolves Braintrust credentials via the
 * Alchemy AuthProvider using the configured profile (defaults to "default").
 */
export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<BraintrustResolvedCredentials>()(
      BRAINTRUST_AUTH_PROVIDER_NAME,
      (creds) => creds,
    ).pipe(
      Effect.map((resolve) => resolve.pipe(Effect.flatMap(validateCredentials), Effect.orDie)),
    ),
  );

/**
 * The credentials {@link providers} use: a `Credentials` provided from outside
 * wins, otherwise {@link fromAuthProvider}.
 */
export const providedOrDefault = () =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
