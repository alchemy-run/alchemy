import { Credentials } from "@distilled.cloud/depot/Credentials";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { DEPOT_AUTH_PROVIDER_NAME, type DepotResolvedCredentials } from "./AuthProvider.ts";

export { Credentials, CredentialsFromEnv, fromToken } from "@distilled.cloud/depot/Credentials";

export const fromAuthProvider = () =>
  Layer.effect(
    Credentials,
    lazyCredentials<DepotResolvedCredentials>()(
      DEPOT_AUTH_PROVIDER_NAME,
      (credentials) => credentials,
    ).pipe(Effect.map(Effect.orDie)),
  );

export const providedOrDefault = () =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fromAuthProvider(),
    ),
    Layer.unwrap,
  );
