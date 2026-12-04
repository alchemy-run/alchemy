import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

/**
 * A pre-built image in a private registry, pulled with `registry`
 * credentials instead of an ambient `docker login`. The test runs the
 * registry on a free port and supplies its address through config.
 */
export class PrivateImageContainer extends Cloudflare.Container<PrivateImageContainer>()(
  "PrivateImageContainer",
  {
    image: Config.String("PRIVATE_CONTAINER_IMAGE"),
    registry: {
      server: Config.String("PRIVATE_CONTAINER_REGISTRY"),
      username: "alchemy",
      password: Config.Redacted("PRIVATE_CONTAINER_PASSWORD"),
    },
  },
) {}

/** Starts the {@link PrivateImageContainer} and proxies a request to its echo server. */
export class PrivateImageObject extends Cloudflare.DurableObject<PrivateImageObject>()(
  "PrivateImageObject",
  Effect.gen(function* () {
    const container = yield* PrivateImageContainer;

    return Effect.gen(function* () {
      const start = container.start({ enableInternet: true });
      const { fetch } = yield* container.getTcpPort(8080);

      return {
        hello: () =>
          Effect.gen(function* () {
            yield* start;
            const response = yield* fetch(HttpClientRequest.get("http://container/"));
            return yield* response.text;
          }),
      };
    });
  }),
) {}
