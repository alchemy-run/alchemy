import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "BunnyMagicContainerExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    // A public image from Docker Hub, pinned to a tag. bunny.net pulls it
    // and serves port 80 through a CDN endpoint on `mc-….bunny.run`.
    const api = yield* Bunny.Containers.Application("Api", {
      image: "traefik/whoami:v1.10",
      env: { WHOAMI_NAME: "alchemy" },
      endpoints: { web: { port: 80 } },
    });

    return {
      url: api.url,
      applicationId: api.applicationId,
    };
  }),
);
