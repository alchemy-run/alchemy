import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";
import { Repo } from "./src/Repo.ts";

export default Alchemy.Stack(
  "CloudflareAIGitPush",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), E2B.providers(), GitHub.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const repo = yield* Repo;
    const api = yield* Api;
    return { url: api.url, repository: repo.htmlUrl };
  }),
);
