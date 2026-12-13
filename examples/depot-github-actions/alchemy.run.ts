import * as Depot from "@alchemy.run/depot";
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Build } from "./src/Build.ts";

export default Alchemy.Stack(
  "DepotGitHubActions",
  {
    providers: Layer.mergeAll(Depot.providers(), GitHub.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const owner = yield* Config.String("GITHUB_REPOSITORY_OWNER");
    const repository = yield* Config.String("DEPOT_BUILD_REPOSITORY_NAME");
    return yield* Build(owner, repository);
  }),
);
