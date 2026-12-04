import * as glue from "@distilled.cloud/aws/glue";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AWSBindings from "../AWSBindings.ts";
import { SearchAssets, type SearchAssetsRequest } from "./SearchAssets.ts";

export const SearchAssetsHttp = Layer.effect(
  SearchAssets,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const searchAssets = yield* AWSBindings.withCredentials(glue.searchAssets);

    return Effect.fn(function* () {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`AWS.Glue.SearchAssets()`({
          policyStatements: [
            // The search covers every asset of the catalog: there is no
            // resource to scope it to.
            { Effect: "Allow", Action: ["glue:SearchAssets"], Resource: ["*"] },
          ],
        });
      }
      return Effect.fn("AWS.Glue.SearchAssets")(function* (request: SearchAssetsRequest) {
        return yield* searchAssets(request);
      });
    });
  }),
);
