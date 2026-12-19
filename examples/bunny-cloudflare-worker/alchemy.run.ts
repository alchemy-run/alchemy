import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api, { Cdn, Files } from "./src/Api.ts";

const providers = () => Layer.mergeAll(Bunny.providers(), Cloudflare.providers());

export default Alchemy.Stack(
  "BunnyCloudflareWorkerExample",
  { providers: providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const files = yield* Files;
    const cdn = yield* Cdn;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      cdnUrl: cdn.url,
      pullZoneId: cdn.pullZoneId,
      zoneName: files.name,
      region: files.region,
      password: files.password,
    };
  }),
);
