import * as Bunny from "@alchemy.run/bunny";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import { effectUIFixture } from "../../Website/EffectUI.ts";
import { devSiteLifecycle, localTags } from "./localSite.ts";

// `dev: true` runs the local providers behind the RPC sidecar, like `alchemy dev`.
const { test } = Test.make({ providers: Bunny.providers(), dev: true });

describe("Bunny.Website.EffectUI local", { tags: localTags }, () => {
  test.provider(
    "alchemy dev runs the project's Vite dev server with no bunny.net resources",
    (stack) =>
      Effect.gen(function* () {
        yield* stack.destroy();

        // The hybrid app: `HtmlServerVite` renders every page in the dev
        // server, prerendered ones included, so each shows the query's count.
        const rootDir = yield* effectUIFixture("hybrid");
        yield* devSiteLifecycle({
          deploy: stack.deploy(Bunny.Website.EffectUI("Web", { rootDir, output: "server" })),
          destroy: stack.destroy(),
          pages: [
            { path: "/about?count=7", marker: 'id="count">7<' },
            { path: "/counter/42?count=3", marker: 'id="count">3<' },
            { path: "/effect-ui-probe.txt", marker: "EFFECT_UI_STATIC_ASSET" },
          ],
        });
      }),
    { timeout: 180_000 },
  );
});
