import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Gateway from "alchemy/Gateway";
import { Stage } from "alchemy/Stage";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { fxName, NodeImage } from "./resources.ts";

/**
 * A deployed host whose `CreateSandbox` uses an existing API key, read from
 * `DAYTONA_V2_API_KEY`, instead of minting one, so the binding needs no user
 * session at deploy.
 */
export default class ExistingKeyHost extends DaytonaV2.Sandbox<ExistingKeyHost>()(
  "ExistingKeyHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const apiKey = yield* Config.Redacted("DAYTONA_V2_API_KEY");
    const stage = yield* Stage;
    const boxes = yield* DaytonaV2.CreateSandbox({ prefix: "alchemy-fx-", apiKey });
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://host").pathname;
        if (path === "/accept") {
          // Returns once Daytona accepts the create, before the sandbox runs.
          const accepted = yield* boxes.create({ name: fxName(stage, "accepted"), wait: false });
          // Search is indexed asynchronously, so a fresh sandbox can take a moment to appear.
          const listed = yield* boxes.search({ name_prefix: accepted.name }).pipe(
            Effect.map((page) => page.sandboxes.find((s) => s.id === accepted.sandboxId)),
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (found) => found !== undefined,
              times: 15,
            }),
          );
          const handle = yield* boxes.get(accepted.sandboxId);
          yield* boxes.delete(accepted.sandboxId);
          return yield* HttpServerResponse.json({
            name: accepted.name,
            status: accepted.status,
            listed: listed !== undefined,
            owned: listed?.labels?.["alchemy.id"] !== undefined,
            handle: handle?.sandboxId === accepted.sandboxId,
          });
        }
        if (path !== "/sandbox") {
          return HttpServerResponse.text("ok");
        }
        const box = yield* boxes.create({ name: fxName(stage, "existing-key") });
        const result = yield* box.exec("echo created");
        yield* boxes.delete(box.sandboxId);
        return yield* HttpServerResponse.json({ name: box.name, stdout: result.stdout.trim() });
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    // The host runs this suite's own code, so its key may live in the sandbox.
    Effect.provide(Layer.mergeAll(DaytonaV2.CreateSandboxHttp, Gateway.Unprotected)),
  ),
) {}
