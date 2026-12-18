import * as machines from "@distilled.cloud/fly-io/machines";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { CredentialsFromAmbientOrEnv } from "./Credentials.ts";
import { bytesToBase64, makeHttpSecretKeyBinding } from "./SecretKeyHttp.ts";
import { Verify, type VerifyRequest } from "./Verify.ts";

/**
 * HTTP implementation of {@link Verify}. Provide it on the
 * {@link Service} or Action Effect.
 *
 *
 * ### Provide the layer
 * **Example:** On a Service
 * ```typescript
 * Effect.gen(function* () {
 *   const verify = yield* Fly.Verify(Signing);
 *   // ...
 * }).pipe(Effect.provide(Fly.VerifyHttp))
 * ```
 *
 * @layer
 * @product Secret Key
 * @provides Fly.Verify
 */
export const VerifyHttp = Layer.effect(
  Verify,
  Effect.suspend(() =>
    makeHttpSecretKeyBinding({
      makeClient: (auth, appName, secretName) =>
        Effect.fn("Fly.Verify")(function* (request: VerifyRequest) {
          // Fly answers 200 only when the signature checks out.
          yield* auth.authorize(
            machines.verifySecretKey({
              app_name: yield* appName,
              secret_name: yield* secretName,
              // The API takes the bytes base64-encoded.
              plaintext: request.plaintext.pipe(Redacted.value, bytesToBase64, Redacted.make),
              signature: bytesToBase64(request.signature),
            }),
          );
          return { valid: true as const };
        }),
    }),
  ),
).pipe(Layer.provide(FetchHttpClient.layer), Layer.provide(CredentialsFromAmbientOrEnv));
