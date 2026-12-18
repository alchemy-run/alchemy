import { createHash } from "node:crypto";
// One file declares the backend: `Convex.Server` bundles it for each runtime and pushes it.
import * as Convex from "@alchemy.run/convex";
import * as Docker from "@alchemy.run/docker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Press from "./fixtures/server/Backend.ts";
import { containerFor, makeSiteBackend, options, startBackend } from "./selfhosted.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Convex.providers(), Docker.providers()),
});

test.provider(
  "a Convex.Server file serves a query, a mutation and a Node.js action",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const backend = yield* makeSiteBackend;
      yield* startBackend(stack, "server", backend);
      yield* stack.deploy(
        Effect.gen(function* () {
          const container = yield* containerFor("Backend-server", backend);
          yield* Press.pipe(
            Convex.deployTo({
              backend: {
                url: Output.map(container.id, () => backend.url),
                adminKey: backend.adminKey,
              },
            }),
          );
        }).pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({ PRESS_TITLE: "Morning" }),
          ),
        ),
      );

      const client = new ConvexHttpClient(backend.url);
      const accepted: unknown = yield* Effect.tryPromise(() =>
        client.mutation(anyApi.press!.submit!, { headline: "From one file" }),
      );
      const read: unknown = yield* Effect.tryPromise(() => client.query(anyApi.press!.read!, {}));
      const printed: unknown = yield* Effect.tryPromise(() =>
        client.action(anyApi.print!.edition!, {}),
      );
      expect(accepted).toBe(true);
      expect(read).toEqual({ title: "Morning", headlines: ["From one file"] });
      expect(printed).toBe(createHash("sha256").update("Morning\nFrom one file").digest("hex"));
      yield* stack.destroy();
    }),
  options,
);
