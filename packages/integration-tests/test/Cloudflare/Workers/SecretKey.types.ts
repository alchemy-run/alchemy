import { SecretKey } from "@alchemy.run/cloudflare/Workers/SecretKey";
import type { Output } from "alchemy/Output";
import type { Config } from "effect/Config";
import type { Redacted } from "effect/Redacted";

type Jwk = { kty: string; k: string };
declare const raw: Redacted<string>;
declare const rawOutput: Output<Redacted<string>>;
declare const rawConfig: Config<Redacted<string>>;
declare const jwk: Redacted<Jwk>;
declare const jwkOutput: Output<Redacted<Jwk>>;
declare const jwkConfig: Config<Redacted<Jwk>>;
declare const plainOutput: Output<string>;
declare const plainConfig: Config<string>;
declare const plainJwkOutput: Output<Jwk>;
const options = { algorithm: { name: "HMAC", hash: "SHA-256" }, usages: ["sign"] } as const;

SecretKey("Raw", { ...options, format: "raw", keyBase64: raw });
SecretKey("RawOutput", { ...options, format: "raw", keyBase64: rawOutput });
SecretKey("RawConfig", { ...options, format: "raw", keyBase64: rawConfig });
SecretKey("Jwk", { ...options, format: "jwk", keyJwk: jwk });
SecretKey("JwkOutput", { ...options, format: "jwk", keyJwk: jwkOutput });
SecretKey("JwkConfig", { ...options, format: "jwk", keyJwk: jwkConfig });

// @ts-expect-error the format determines which material is accepted
SecretKey("WrongFormat", { ...options, format: "raw", keyJwk: jwk });

// @ts-expect-error a plain string is not Redacted
SecretKey("PlainRaw", { ...options, format: "raw", keyBase64: "plain" });
// @ts-expect-error an Output must resolve to a Redacted value
SecretKey("PlainRawOutput", { ...options, format: "raw", keyBase64: plainOutput });
// @ts-expect-error a Config must resolve to a Redacted value
SecretKey("PlainRawConfig", { ...options, format: "raw", keyBase64: plainConfig });
// @ts-expect-error a plain JWK is not Redacted
SecretKey("PlainJwk", { ...options, format: "jwk", keyJwk: { kty: "oct", k: "plain" } });
// @ts-expect-error an Output must resolve to a Redacted JWK
SecretKey("PlainJwkOutput", { ...options, format: "jwk", keyJwk: plainJwkOutput });
// @ts-expect-error the whole JWK is Redacted, not its members
SecretKey("JwkMember", { ...options, format: "jwk", keyJwk: { kty: "oct", k: rawOutput } });
