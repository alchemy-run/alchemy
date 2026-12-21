import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import * as Effect from "effect/Effect";
import { Base64, Base64Url } from "effect/encoding";
import * as Redacted from "effect/Redacted";
import * as path from "pathe";

// The env keys intentionally differ from the descriptor names.
export const secretKeyEnvWorker = (source: "direct" | "output" | "member") =>
  Effect.gen(function* () {
    const key = yield* Random("EnvKey");
    const algorithm = { name: "HMAC", hash: "SHA-256" };
    return yield* Cloudflare.Worker("EnvWorker", {
      main: path.resolve(import.meta.dirname, "async.ts"),
      env: {
        SIGN: Cloudflare.Workers.SecretKey("RawDescriptor", {
          format: "raw",
          algorithm,
          usages: ["sign"],
          keyBase64:
            source === "direct"
              ? Redacted.make("AQID")
              : key.text.pipe(Output.map((s) => Base64.encode(Redacted.value(s)))),
        }),
        VERIFY: Cloudflare.Workers.SecretKey("JwkDescriptor", {
          format: "jwk",
          algorithm,
          usages: ["verify"],
          keyJwk:
            source === "member"
              ? {
                  kty: "oct",
                  k: key.text.pipe(Output.map((s) => Base64Url.encode(Redacted.value(s)))),
                }
              : source === "output"
                ? key.text.pipe(
                    Output.map((s) =>
                      Redacted.make({
                        kty: "oct",
                        k: Base64Url.encode(Redacted.value(s)),
                      }),
                    ),
                  )
                : Redacted.make({ kty: "oct", k: "AQID" }),
        }),
      },
    });
  });

export type Env = Cloudflare.InferEnv<ReturnType<typeof secretKeyEnvWorker>>;
