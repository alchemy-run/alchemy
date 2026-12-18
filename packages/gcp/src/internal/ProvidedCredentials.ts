import { Credentials } from "@distilled.cloud/gcp/Credentials";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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
