// An Effect Edge Script that serves an Effect `HttpApi`: this file is both
// the declaration the stack deploys and the program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { JobApiLive } from "./JobApiLive.ts";
import { JobStorageZone } from "./JobStorage.ts";

// `HttpPlatform.layer` needs a file system, which an Edge Script has none
// of. The API serves no files, so its two file responses are never called.
const HttpPlatformStub = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "web",
  compression: {
    algorithms: new Set<never>(),
    compressResponse: (response) => Effect.succeed(response),
  },
  fileResponse: () => Effect.die("HttpPlatform.fileResponse not supported"),
  fileWebResponse: () => Effect.die("HttpPlatform.fileWebResponse not supported"),
});

/**
 * The Job API on a bunny.net Edge Script. `HttpRouter.toHttpEffect` turns the
 * `HttpApi` layer into the script's `fetch`. Building it runs the handlers'
 * init once, which binds the `Jobs` storage zone to the script.
 */
export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  HttpRouter.toHttpEffect(JobApiLive).pipe(
    Effect.map((fetch) => ({
      // The script is served through a pull zone: nothing it answers is cached.
      fetch: Effect.map(fetch, HttpServerResponse.setHeader("cache-control", "no-store")),
    })),
    Effect.provide(Layer.mergeAll(JobStorageZone, HttpPlatformStub, Etag.layer, Path.layer)),
  ),
) {}
