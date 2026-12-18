import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import { artServer } from "./Vision.ts";

export const localArt = (called: (key: string) => void, connected?: () => void) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      connected?.();
      const { handler, dispose } = HttpRouter.toWebHandler(artServer, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      return HttpClient.make((request) =>
        Effect.gen(function* () {
          const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie);
          if (web.headers.get("mcp-method") === "tools/call") {
            const body = (yield* Effect.promise(() => web.clone().json())) as {
              params: { _meta: { "alchemy.run/idempotencyKey": string } };
            };
            called(body.params._meta["alchemy.run/idempotencyKey"]);
          }
          const response = yield* Effect.promise(() => handler(web));
          return HttpClientResponse.fromWeb(request, response);
        }),
      );
    }),
  );
