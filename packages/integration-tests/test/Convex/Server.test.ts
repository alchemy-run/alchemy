import { createHash } from "node:crypto";
import * as Convex from "@alchemy.run/convex";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { ConvexHttpClient } from "convex/browser";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import PressLive, { Press } from "./fixtures/server/Backend.ts";
import { testName } from "./support.ts";

const { test } = Test.make({ providers: Convex.providers() });

test.provider(
  "Convex.Server deploys functions, components, a Node.js action and HTTP routes to Convex Cloud",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("server");
      const program = Effect.gen(function* () {
        const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
        const deployment = yield* Convex.Deployment("Deployment", { project, type: "preview" });
        return yield* Press.deploy({ deployment });
      }).pipe(
        Effect.provide(PressLive),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ PRESS_TITLE: "Morning", VAULT_SUFFIX: "!" }),
        ),
      );
      const { url, siteUrl } = yield* stack.deploy(program);
      const api = Convex.api<typeof Press>();
      const client = new ConvexHttpClient(url);
      yield* Effect.tryPromise(async () => {
        expect(await client.mutation(api.press.submit, { headline: "First" })).toBe(true);
        const edition = { title: "Morning", headlines: ["First!"] };
        expect(await client.query(api.press.read, {})).toEqual(edition);
        expect(await client.action(api.print.edition, {})).toBe(
          createHash("sha256").update("Morning\nFirst!").digest("hex"),
        );
        expect(await (await fetch(siteUrl + "/headlines")).json()).toEqual(edition);
      });
      const again = yield* stack.plan(program);
      expect(again.resources.PressPush?.action).toBe("noop");
      yield* stack.destroy();
    }),
  { tags: ["provider:convex", "provider:convex:functions", "live"], timeout: 300_000 },
);
