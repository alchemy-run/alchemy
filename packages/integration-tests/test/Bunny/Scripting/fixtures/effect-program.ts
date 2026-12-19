// The program both Effect fixtures run. `effect-script.ts` and
// `effect-script-v2.ts` declare the same script ("EffectApi") around it with
// a different version and environment, so deploying one after the other is
// an update that changes the code and the environment.
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { bindEnvOutputs } from "../../../EnvValues.ts";

export interface EffectBody {
  version: string;
  mode: string;
  greeting: string;
  apiKeyDigest: string;
  bound: {
    plain: { redacted: boolean; value: unknown; raw?: string | null };
    secret: { redacted: boolean; value: unknown };
  };
  finalized: number;
}

const digest = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((bytes) =>
      Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

export const program = (version: string) =>
  Effect.gen(function* () {
    // Construction: read once per isolate, and recorded at deploy.
    const mode = yield* Config.String("EFFECT_SCRIPT_MODE");
    // What a binding does: bind a plain Output and a secret one through the
    // runtime context, and read them back in the handler.
    const bound = yield* bindEnvOutputs(Output.literal("source"));
    // Requests whose finalizer ran in this isolate.
    const finalized = yield* Ref.make(0);

    return {
      fetch: Effect.gen(function* () {
        // Asynchronous on purpose: it finishes after the response is sent.
        yield* Effect.addFinalizer(() =>
          Effect.sleep("250 millis").pipe(
            Effect.andThen(Ref.update(finalized, (count) => count + 1)),
          ),
        );
        // The script's own `env`: a variable and a secret.
        const greeting = yield* Config.String("GREETING");
        const apiKey = yield* Config.Redacted("API_KEY");
        const body: EffectBody = {
          version,
          mode,
          greeting,
          // Proves the secret arrived without printing it.
          apiKeyDigest: yield* digest(Redacted.value(apiKey)),
          bound: yield* bound,
          finalized: yield* Ref.get(finalized),
        };
        return yield* HttpServerResponse.json(body, {
          headers: { "cache-control": "no-store" },
        });
      }).pipe(Effect.orDie),
    };
  });
