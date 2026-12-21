import { SecretKey } from "@alchemy.run/cloudflare/Workers/SecretKey";
import type { Output } from "alchemy/Output";
import type { Redacted } from "effect/Redacted";

declare const raw: Output<string>;
declare const protectedRaw: Output<Redacted<string>>;
declare const jwk: Output<{ kty: string; k: string }>;
declare const protectedJwk: Output<Redacted<{ kty: string; k: string }>>;
const options = { algorithm: { name: "HMAC", hash: "SHA-256" }, usages: ["sign"] } as const;

SecretKey("Raw", { ...options, format: "raw", keyBase64: raw });
SecretKey("ProtectedRaw", { ...options, format: "raw", keyBase64: protectedRaw });
SecretKey("Jwk", { ...options, format: "jwk", keyJwk: jwk });
SecretKey("ProtectedJwk", { ...options, format: "jwk", keyJwk: protectedJwk });
SecretKey("Member", { ...options, format: "jwk", keyJwk: { kty: "oct", k: raw } });

// @ts-expect-error the format still determines which material is accepted
SecretKey("WrongFormat", { ...options, format: "raw", keyJwk: jwk });
// @ts-expect-error a JWK requires the key type
SecretKey("MissingType", { ...options, format: "jwk", keyJwk: { k: raw } });

// @ts-expect-error raw literal material must be Redacted
SecretKey("PlainRaw", { ...options, format: "raw", keyBase64: "plain" });
// @ts-expect-error a literal JWK secret member must be Redacted
SecretKey("PlainJwk", { ...options, format: "jwk", keyJwk: { kty: "oct", k: "plain" } });
