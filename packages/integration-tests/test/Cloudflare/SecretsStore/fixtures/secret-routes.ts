import type { ReadSecretClient } from "@alchemy.run/cloudflare/SecretsStore/ReadSecret";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

/**
 * Shared route that drives every shape of the {@link ReadSecretClient} so both
 * invocation-style fixtures (effect-worker via `ReadSecret`, async-worker via
 * the `env` async binding) exercise the same client surface over `fetch`:
 *
 * - `client.get()` — reads the value
 * - `client.raw` — the underlying `SecretsStoreSecret` binding
 *
 * Returns `undefined` for unmatched paths so the worker shell can 404.
 */
export const secretRoutes = (client: ReadSecretClient, url: URL) =>
  Effect.gen(function* () {
    if (url.pathname === "/secret") {
      const viaGet = yield* client.get().pipe(Effect.orDie);
      const raw = yield* client.raw.pipe(Effect.orDie);
      const viaRaw = yield* Effect.promise(() => raw.get());
      return yield* HttpServerResponse.json({
        value: Redacted.value(viaGet),
        viaGet: Redacted.value(viaGet),
        viaRaw,
      });
    }
    return undefined;
  });
