import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ContextRelative, AbsolutePath } from "./containers.ts";

/** Fronts {@link ContextRelative}; `read` returns the container's status and body for `path`. */
export class ContextRelativeObject extends Cloudflare.DurableObject<ContextRelativeObject>()(
  "DockerfileContextRelativeObject",
  Effect.gen(function* () {
    const container = yield* ContextRelative;
    return Effect.gen(function* () {
      const start = container.start({ enableInternet: false });
      const { fetch } = yield* container.getTcpPort(8080);
      return {
        read: (path: string) =>
          Effect.gen(function* () {
            yield* start;
            const response = yield* fetch(HttpClientRequest.get(`http://container${path}`));
            return { status: response.status, body: yield* response.text };
          }),
      };
    });
  }),
) {}

export class AbsolutePathObject extends Cloudflare.DurableObject<AbsolutePathObject>()(
  "DockerfileAbsolutePathObject",
  Effect.gen(function* () {
    yield* AbsolutePath;
    return Effect.succeed({});
  }),
) {}

/** `GET /<file>` proxies to the {@link ContextRelative} container's httpd. */
export default class DockerfilePathWorker extends Cloudflare.Worker<DockerfilePathWorker>()(
  "DockerfilePathWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const objects = yield* ContextRelativeObject;
    yield* AbsolutePathObject;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        const result = yield* objects
          .getByName("default")
          .read(url.pathname)
          .pipe(
            Effect.catchCause((cause) =>
              Effect.succeed({ status: 0, body: `CONTAINER_UNREACHABLE: ${cause}` }),
            ),
          );
        return yield* HttpServerResponse.json(result);
      }),
    };
  }),
) {}
