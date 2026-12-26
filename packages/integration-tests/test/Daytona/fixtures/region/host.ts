import * as Daytona from "@alchemy.run/daytona";
import * as Gateway from "alchemy/Gateway";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { NodeImage } from "../bindings/resources.ts";

/** A private region whose runners the host manages (needs the `byoc_regions` entitlement). */
export const RunnersRegion = Daytona.Region("RunnersRegion", { parentRegionId: "us-east" });

/** A deployed host listing the runners of `RunnersRegion` through `ManageRegionRunners`. */
export default class RegionRunnersHost extends Daytona.Sandbox<RegionRunnersHost>()(
  "RegionRunnersHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const runners = yield* Daytona.ManageRegionRunners(yield* RunnersRegion);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://host");
        if (url.pathname === "/runners") {
          const page = yield* runners.listRegionRunners();
          return yield* HttpServerResponse.json({
            regionId: yield* runners.regionId,
            runners: page.runners.map((r) => r.id),
          });
        }
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Daytona.ManageRegionRunnersHttp,
        // The host runs this suite's own code, so its key may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
