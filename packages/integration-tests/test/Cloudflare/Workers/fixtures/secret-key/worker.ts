import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import { Base64, Base64Url } from "effect/encoding";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

/**
 * Fixture worker for `SecretKey.local.test.ts`.
 *
 * Uses the `Cloudflare.Workers.SecretKey` capability to attach two
 * `secret_key` bindings carrying the same HMAC key material in different
 * formats derived from the same Random — `raw` and `jwk` — so a signature produced with one must verify with the other,
 * proving both format paths decode to the same CryptoKey.
 */
export default class SecretKeyWorker extends Cloudflare.Worker<SecretKeyWorker>()(
  "SecretKeyLocalWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const secret = yield* Random("SecretKeySource");
    const rawKey = yield* Cloudflare.Workers.SecretKey("HMAC_KEY_RAW", {
      format: "raw",
      algorithm: { name: "HMAC", hash: "SHA-256" },
      usages: ["sign", "verify"],
      keyBase64: secret.text.pipe(
        Output.map((text) => Redacted.make(Base64.encode(Redacted.value(text)))),
      ),
    });
    const jwkKey = yield* Cloudflare.Workers.SecretKey("HMAC_KEY_JWK", {
      format: "jwk",
      algorithm: { name: "HMAC", hash: "SHA-256" },
      usages: ["sign", "verify"],
      keyJwk: secret.text.pipe(
        Output.map((text) =>
          Redacted.make({ kty: "oct", k: Base64Url.encode(Redacted.value(text)) }),
        ),
      ),
    });
    return {
      fetch: Effect.gen(function* () {
        const raw = yield* rawKey;
        const jwk = yield* jwkKey;
        const data = new TextEncoder().encode("hello");
        // Sign with the raw-format key, verify with the jwk-format key —
        // both bindings carry the same material, so this only succeeds if
        // both formats imported correctly.
        const signature = yield* Effect.promise(() => crypto.subtle.sign("HMAC", raw, data));
        const crossVerified = yield* Effect.promise(() =>
          crypto.subtle.verify("HMAC", jwk, signature, data),
        );
        return yield* HttpServerResponse.json({
          crossVerified,
          rawIsCryptoKey: raw instanceof CryptoKey,
          jwkIsCryptoKey: jwk instanceof CryptoKey,
          algorithm: raw.algorithm.name,
          usages: [...raw.usages].sort(),
          extractable: raw.extractable,
        });
      }),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.SecretKeyBinding)),
) {}
