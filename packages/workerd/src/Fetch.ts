import type * as runtime from "@cloudflare/workers-types";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { bindingName } from "alchemy/Util/BindingName";
import { fetchWithFetcher } from "alchemy/Workers/Workerd/FetcherRequest";
import * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import { type Worker, WorkerEnvironment } from "./Worker.ts";
import { Worker as HostWorker } from "./Worker.ts";

/**
 * Bind another Worker of the pool and obtain a function that sends it a
 * request. The request goes from isolate to isolate inside the node: it
 * never leaves the process, and needs no address or credential.
 *
 * `Fetch` is at once the binding's Context tag, its type, and the callable:
 * `yield* Workerd.Fetch(Backend)`.
 *
 * ### Calling another Worker over HTTP
 * **Example:** Forward a request to a backend Worker
 * ```typescript
 * export default class Front extends Workerd.Worker<Front>()(
 *   "Front",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const backend = yield* Workerd.Fetch(yield* Backend);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const response = yield* backend(HttpClientRequest.get("http://backend/health"));
 *         return HttpServerResponse.text(yield* response.text);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Workerd.FetchBinding)),
 * ) {}
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export interface Fetch extends Binding.Service<
  Fetch,
  "Workerd.Fetch",
  (
    worker: Worker,
  ) => Effect.Effect<
    (
      request: HttpClientRequest.HttpClientRequest,
    ) => Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      HttpClientError.RequestError,
      RuntimeContext
    >
  >
> {}

export const Fetch = Binding.Service<Fetch>("Workerd.Fetch");

/** Implementation of the {@link Fetch} binding over a service binding. */
export const FetchBinding = Layer.effect(
  Fetch,
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const host = yield* HostWorker;

    return Effect.fn(function* (worker: Worker) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* host.bind`${worker}`({
          bindings: [{ type: "service", name: bindingName(worker), service: worker.workerName }],
        });
      }
      // Lazy — the binding is not in `env` until the Worker runs.
      const fetcher = Effect.sync(
        () => (env as Record<string, runtime.Fetcher>)[bindingName(worker)]!,
      ) as Effect.Effect<runtime.Fetcher, never, RuntimeContext>;

      return (request: HttpClientRequest.HttpClientRequest) =>
        Effect.flatMap(fetcher, (f) =>
          fetchWithFetcher(f, request, "Service binding fetch failed"),
        );
    });
  }),
);
