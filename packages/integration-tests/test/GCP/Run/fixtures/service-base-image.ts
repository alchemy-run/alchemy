import * as GCP from "@alchemy.run/gcp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Effect-native Cloud Run Service built on `node:24-slim` in place of the
 * Node runtime's default `node:26-slim`. `fetch` reports the Node version
 * it runs on. Deployed from {@link ../Service.test.ts}.
 */
export default class BaseImageService extends GCP.Function<BaseImageService>()(
  "BaseImageService",
  {
    main: import.meta.url,
    location: "us-central1",
    invokerIamDisabled: true,
    baseImage: "node:24-slim",
  },
  Effect.gen(function* () {
    return {
      fetch: HttpServerResponse.json({ node: process.version }).pipe(Effect.orDie),
    };
  }),
) {}
