import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { NodeImage } from "./resources.ts";

/**
 * A deployed host whose `CreateSandbox` uses the deploy's own API key instead
 * of minting one, so it deploys without a user session.
 */
export default class ExistingKeyHost extends DaytonaV2.Sandbox<ExistingKeyHost>()(
  "ExistingKeyHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const apiKey = yield* Config.Redacted("DAYTONA_V2_API_KEY");
    const boxes = yield* DaytonaV2.CreateSandbox({ prefix: "alchemy-fx-", apiKey });
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (new URL(request.url, "http://host").pathname !== "/sandbox") {
          return HttpServerResponse.text("ok");
        }
        const box = yield* boxes.create({ name: "alchemy-fx-existing-key" });
        const result = yield* box.exec("echo created");
        yield* boxes.delete(box.sandboxId);
        return yield* HttpServerResponse.json({ name: box.name, stdout: result.stdout.trim() });
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(Effect.provide(DaytonaV2.CreateSandboxHttp)),
) {}
