import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import Api, { assistant } from "./Api.ts";

export default Alchemy.Stack(
  "NanocodeSaaS",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* Cloudflare.Worker("Authority", {
      main: new URL("./Authority.ts", import.meta.url).href,
      workersDev: false,
      env: { TENANTS: yield* Config.Redacted("TENANTS") },
    });
    yield* assistant;
    const api = yield* Api;
    return { url: api.url.as<string>() };
  }),
);
