import * as Fly from "@alchemy.run/fly";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

export const KMS_ONLY_PLAINTEXT = "alchemy-kms-only-roundtrip";

export const KmsOnlySite = Fly.App("KmsOnlySite", {
  enableSubdomains: true,
});

export const KmsOnlyIp = Fly.IpAssignment("KmsOnlyShared", {
  app: KmsOnlySite,
  type: "shared_v4",
});

export const KmsOnlyBoxKey = Fly.SecretKey("KmsOnlyBox", {
  app: KmsOnlySite,
  type: "nacl_secretbox",
});

export const KmsOnlySignKey = Fly.SecretKey("KmsOnlySigning", {
  app: KmsOnlySite,
  type: "nacl_sign",
});

/**
 * HTTP Service binding only Fly KMS capabilities (no Secret/App API bindings).
 * Used to verify `FLY_API_TOKEN` is never injected into KMS-only Services.
 */
export default class KmsOnlyApi extends Fly.Service<KmsOnlyApi>()(
  "KmsOnlyApi",
  {
    app: KmsOnlySite,
    main: import.meta.url,
    region: "iad",
    port: 3000,
    guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
  },
  Effect.gen(function* () {
    const encrypt = yield* Fly.Encrypt(KmsOnlyBoxKey);
    const decrypt = yield* Fly.Decrypt(KmsOnlyBoxKey);
    const sign = yield* Fly.Sign(KmsOnlySignKey);
    const verify = yield* Fly.Verify(KmsOnlySignKey);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://service");
        if (url.pathname === "/kms") {
          const payload = new TextEncoder().encode(KMS_ONLY_PLAINTEXT);
          const encrypted = yield* encrypt({ plaintext: Redacted.make(payload) });
          const decrypted = yield* decrypt({ ciphertext: encrypted.ciphertext });
          const signed = yield* sign({ plaintext: Redacted.make(payload) });
          const verified = yield* verify({
            plaintext: Redacted.make(payload),
            signature: signed.signature,
          });
          return yield* HttpServerResponse.json({
            hasFlyApiToken: process.env.FLY_API_TOKEN !== undefined,
            decrypted: new TextDecoder().decode(Redacted.value(decrypted.plaintext)),
            valid: verified.valid,
          });
        }
        return yield* HttpServerResponse.json({ ok: true });
      }).pipe(
        Effect.catch((error) => HttpServerResponse.json({ error: String(error) }, { status: 500 })),
      ),
    };
  }).pipe(Effect.provide([Fly.EncryptHttp, Fly.DecryptHttp, Fly.SignHttp, Fly.VerifyHttp])),
) {}
