import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

export default class PolarEventSourceWorker extends Cloudflare.Worker<PolarEventSourceWorker>()(
  "PolarEventSourceWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const log = yield* Cloudflare.KV.Namespace("PolarEventLog");
    const kv = yield* Cloudflare.KV.ReadWriteNamespace(log);
    const createCustomer = yield* Polar.CreateCustomer();
    const deleteCustomer = yield* Polar.DeleteCustomer();

    yield* Polar.consumeEvents(
      { events: ["customer.created"] },
      Effect.fn(function* (event) {
        const customer = event.data as { id: string; external_id: string | null };
        // Record the delivery under the customer's external id.
        yield* kv.put(`created:${customer.external_id}`, customer.id).pipe(Effect.orDie);
      }),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        const externalId = url.searchParams.get("external_id") ?? "";
        if (url.pathname === "/seen") {
          const id = yield* kv.get(`created:${externalId}`).pipe(Effect.orDie);
          return yield* HttpServerResponse.json({ id: id ?? null });
        }
        if (url.pathname === "/customers" && request.method === "POST") {
          const customer = yield* createCustomer({
            body: { email: `polar-test+${externalId}@alchemy.run`, external_id: externalId },
          }).pipe(Effect.orDie);
          return yield* HttpServerResponse.json({ id: customer.id }, { status: 201 });
        }
        if (url.pathname === "/customers" && request.method === "DELETE") {
          yield* deleteCustomer({ id: url.searchParams.get("id") ?? "" }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
            Effect.orDie,
          );
          return HttpServerResponse.empty({ status: 204 });
        }
        return HttpServerResponse.text("ok");
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.KV.ReadWriteNamespaceBinding,
        Polar.CreateCustomerHttp,
        Polar.DeleteCustomerHttp,
        Polar.ConsumeEventsLive,
      ),
    ),
  ),
) {}
