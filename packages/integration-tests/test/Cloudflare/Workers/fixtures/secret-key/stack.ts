import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { Base64, Base64Url } from "effect/encoding";
import * as Redacted from "effect/Redacted";
import * as path from "pathe";

const literal = {
  raw: Redacted.make("AQID"),
  jwk: Redacted.make({ kty: "oct", k: "AQID" }),
};

// The env keys intentionally differ from the descriptor names.
export const secretKeyEnvWorker = (source: "literal" | "config" | "output") =>
  Effect.gen(function* () {
    const key = yield* Random("EnvKey");
    const algorithm = { name: "HMAC", hash: "SHA-256" };
    const material = {
      literal,
      config: { raw: Config.succeed(literal.raw), jwk: Config.succeed(literal.jwk) },
      output: {
        raw: key.text.pipe(
          Output.map((text) => Redacted.make(Base64.encode(Redacted.value(text)))),
        ),
        jwk: key.text.pipe(
          Output.map((text) =>
            Redacted.make({ kty: "oct", k: Base64Url.encode(Redacted.value(text)) }),
          ),
        ),
      },
    }[source];
    return yield* Cloudflare.Worker("EnvWorker", {
      main: path.resolve(import.meta.dirname, "async.ts"),
      env: {
        SIGN: Cloudflare.Workers.SecretKey("RawDescriptor", {
          format: "raw",
          algorithm,
          usages: ["sign"],
          keyBase64: material.raw,
        }),
        VERIFY: Cloudflare.Workers.SecretKey("JwkDescriptor", {
          format: "jwk",
          algorithm,
          usages: ["verify"],
          keyJwk: material.jwk,
        }),
      },
    });
  });

export type Env = Cloudflare.InferEnv<ReturnType<typeof secretKeyEnvWorker>>;
