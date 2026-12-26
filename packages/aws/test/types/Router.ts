import * as AWS from "@alchemy.run/aws";
import * as Effect from "effect/Effect";

// A Router may return explicit undefined values inside bindTargets. Strict
// consumers must be able to pass it directly without losing hostname bindings.
export const sites = Effect.gen(function* () {
  const router = yield* AWS.Website.Router("Router", {});
  router satisfies AWS.Website.WebsiteRouterRef;
  yield* AWS.Website.EffectUI("Web", { domain: { router } });
  yield* AWS.Website.StaticSite("Docs", { domain: { router, path: "/docs" } });
});
