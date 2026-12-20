/**
 * Shared scaffolding for the AI proxy bindings: each grants `read` on the
 * bound AI secret, which lets the proxy use that provider key. Lives in
 * `internal/`, so the published package doesn't expose it.
 */
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import type { AiSecret } from "../AiSecret.ts";
import { type BraintrustAuth, type Grant, makeHttpBinding } from "../BraintrustBindings.ts";

const aiSecretId = (secret: AiSecret) => secret.aiSecretId;

const AI_SECRET_READ: Grant = { objectType: "ai_secret", permission: "read" };

/**
 * A proxy binding that sends the bound secret's name as `endpoint_name`, so
 * the proxy uses that secret even when the host can read another one for the
 * same model. Braintrust ignores it on embeddings and completions (seen
 * 2026-12-19), which pick among the readable secrets by `model`.
 */
export const makePinnedProxyBinding =
  <Client>(
    binding: string,
    client: (auth: BraintrustAuth, endpointName: Effect.Effect<string>) => Client,
  ) =>
  (secret: AiSecret) =>
    Effect.gen(function* () {
      const endpointName = yield* (secret.name as Output.Output<string, never>).asEffect();
      return yield* makeHttpBinding({
        binding,
        id: aiSecretId,
        grants: [AI_SECRET_READ],
        client: (auth) => client(auth, endpointName),
      })(secret);
    });
