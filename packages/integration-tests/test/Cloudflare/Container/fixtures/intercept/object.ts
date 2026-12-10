import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

/** Only the owning object's `interceptOutboundHttp` answers this host. */
export const INTERCEPT_HOST = "intercept.internal";

/** Only the `Egress` entrypoint answers this host. */
export const EGRESS_HOST = "egress.internal";

/**
 * A named entrypoint of the Worker that hosts the object. The object routes
 * its container's outbound HTTP here, with the tenant as the call's props.
 */
export class Egress extends Cloudflare.WorkerEntrypoint<Egress, {}>()("Egress", {
  props: Schema.Struct({ tenant: Schema.String }),
}) {}

export const EgressLive = Egress.make(
  Effect.gen(function* () {
    const props = yield* Egress.props;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { tenant } = yield* props;
        return HttpServerResponse.text(
          `egress for ${tenant} ${request.headers.host}${request.url}`,
        );
      }),
    };
  }),
);

class InterceptContainer extends Cloudflare.Container<InterceptContainer>()("InterceptContainer", {
  // Template string, not `path.join(import.meta.dirname, …)`: this module is
  // bundled into the Worker and `import.meta.dirname` is undefined there.
  context: `${import.meta.dirname}/context`,
}) {}

/**
 * Durable Object that owns an {@link InterceptContainer} through
 * `yield* InterceptContainer` and routes the container's outbound HTTP back to itself:
 * the Fetcher it registers is a stub for its own id, so intercepted requests
 * arrive at its `fetch`.
 */
export class InterceptContainerObject extends Cloudflare.DurableObject<InterceptContainerObject>()(
  "InterceptContainerObject",
  Effect.gen(function* () {
    const container = yield* InterceptContainer;
    const state = yield* Cloudflare.DurableObjectState;
    const env = yield* Cloudflare.WorkerEnvironment;
    const egress = yield* Egress;

    return Effect.gen(function* () {
      const self = Cloudflare.fromCloudflareFetcher(env.InterceptContainerObject.get(state.id));
      // Starting is idempotent: a no-op once the container is running.
      const start = container.start({ enableInternet: false });
      const { fetch } = yield* container.getTcpPort(8080);

      const probe = (url: string) =>
        Effect.gen(function* () {
          const response = yield* fetch(
            HttpClientRequest.get(`http://container/probe?url=${encodeURIComponent(url)}`),
          );
          return yield* response.text;
        });

      return {
        // The container's intercepted requests.
        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          return HttpServerResponse.text(`intercepted ${request.headers.host}${request.url}`);
        }),
        probeHost: () =>
          start.pipe(
            Effect.andThen(container.interceptOutboundHttp(INTERCEPT_HOST, self)),
            Effect.andThen(probe(`http://${INTERCEPT_HOST}/hello`)),
          ),
        // The entrypoint's client carries its props; the container can only
        // send requests through it.
        probeEgress: (tenant: string) =>
          start.pipe(
            Effect.andThen(container.interceptOutboundHttp(EGRESS_HOST, egress({ tenant }))),
            Effect.andThen(probe(`http://${EGRESS_HOST}/hello`)),
          ),
        probeAll: () =>
          start.pipe(
            Effect.andThen(container.interceptAllOutboundHttp(self)),
            Effect.andThen(probe("http://any.example/hello")),
          ),
      };
    });
  }),
) {}
