import { Credentials } from "@distilled.cloud/gcp/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as DirectoryDelegation from "../Directory/Delegation.ts";
import { fromCredentials, GcpEnvironment } from "../Environment.ts";

/**
 * The GCP `Credentials` the caller provided, else `fallback` (the profile
 * resolver). `GCP.providers()` and `GCP.state()` use it so credentials
 * provided from outside — the metadata server, a minted token — win, and the
 * profile store is never built.
 */
export const providedCredentialsOr = <E, R>(fallback: Layer.Layer<Credentials, E, R>) =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(Credentials, provided.value) : fallback,
    ),
    Layer.unwrap,
  );

/**
 * The `GcpEnvironment` the caller provided, else one built from the
 * `Credentials` in context.
 */
export const providedEnvironmentOrFromCredentials = () =>
  GcpEnvironment.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided) ? Layer.succeed(GcpEnvironment, provided.value) : fromCredentials(),
    ),
    Layer.unwrap,
  );

/**
 * The Workspace delegation `GCP.Directory` resources use, next to the
 * `Credentials` {@link providedCredentialsOr} picks: from the environment
 * when the caller provided `Credentials` (the profile store is never built),
 * else from the profile `fallback` reads. Both profile readers share one
 * profile store, built here and kept out of the layer's outputs.
 */
export const providedCredentialsWithDelegationOr = <E, R>(
  fallback: Layer.Layer<Credentials, E, R>,
) =>
  Credentials.pipe(
    Effect.serviceOption,
    Effect.map((provided) =>
      Option.isSome(provided)
        ? DirectoryDelegation.fromEnvironment().pipe(
            Layer.provideMerge(Layer.succeed(Credentials, provided.value)),
          )
        : DirectoryDelegation.fromAuthProvider().pipe(
            Layer.provideMerge(fallback),
            Layer.provide(ProfileStoreLive),
          ),
    ),
    Layer.unwrap,
  );
