import * as YandexCloud from "@alchemy.run/yandex-cloud";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Answers with the `GREETING` Config value bound at deploy, the request's method, query and body. */
export default class EffectFunction extends YandexCloud.Functions.Function<EffectFunction>()(
  "EffectFunction",
  // A Config value is bound as a secret; keep it in the function's own
  // environment so the test stays in the free tier.
  { main: import.meta.url, public: true, secretEnv: "env" },
  Effect.gen(function* () {
    const greeting = yield* Config.String("GREETING");
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const body = request.method === "POST" ? yield* request.text : "";
        const url = new URL(request.url, "http://x");
        return yield* HttpServerResponse.json({
          greeting,
          method: request.method,
          name: url.searchParams.get("name"),
          body,
        });
      }).pipe(Effect.orDie),
    };
  }),
) {}
