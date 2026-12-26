import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { customersDeleteExternal, webhooksListWebhookEndpoints } from "@distilled.cloud/polar";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import PolarEventSourceWorker from "./fixtures/event-source-worker.ts";
import { polarSandbox } from "./limit.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), Polar.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const tags = ["provider:polar", "provider:polar:webhook-endpoint", "provider:cloudflare", "live"];

const Stack = Alchemy.Stack(
  "PolarEventSourceStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* PolarEventSourceWorker;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { exclusive: polarSandbox, timeout: 300_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: polarSandbox,
  timeout: 300_000,
});

const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status < 300 ? response.json : Effect.fail(new Error(`HTTP ${response.status}`)),
    ),
    Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }),
  );

// `test.provider` supplies Polar credentials for the endpoint lookup.
test.provider(
  "a customer.created delivery reaches the Worker's handler",
  () =>
    Effect.gen(function* () {
      const { url } = yield* stack;
      const base = url.replace(/\/+$/, "");

      // The endpoint consumeEvents created points at the Worker.
      const endpoints = yield* webhooksListWebhookEndpoints.items({}).pipe(Stream.runCollect);
      const endpoint = Array.from(endpoints).find((e) => e.url === `${base}/webhooks/polar`);
      expect(endpoint?.events).toEqual(["customer.created"]);

      // An unsigned delivery is refused before the handler runs.
      const forged = yield* HttpClient.execute(
        HttpClientRequest.post(`${base}/webhooks/polar`).pipe(
          HttpClientRequest.bodyJsonUnsafe({ type: "customer.created", data: {} }),
        ),
      ).pipe(
        // A fresh workers.dev URL answers 404 until the edge has it.
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (response) => response.status !== 404,
          times: 20,
        }),
      );
      expect(forged.status).toEqual(401);

      const externalId = `alchemy-events-${base
        .replace(/[^a-z0-9]/gi, "")
        .slice(-16)
        .toLowerCase()}`;
      // Polar refuses a second customer with this external id, and an
      // interrupted run leaves one behind.
      yield* customersDeleteExternal({ external_id: externalId }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
      const created = (yield* send(
        HttpClientRequest.post(`${base}/customers?external_id=${externalId}`),
      )) as { id: string };

      const seen = yield* send(
        HttpClientRequest.get(`${base}/seen?external_id=${externalId}`),
      ).pipe(
        Effect.map((body) => (body as { id: string | null }).id),
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (id) => id !== null,
          times: 20,
        }),
        Effect.ensuring(
          Effect.ignore(
            HttpClient.execute(HttpClientRequest.delete(`${base}/customers?id=${created.id}`)),
          ),
        ),
      );
      expect(seen).toEqual(created.id);
    }),
  { tags, timeout: 240_000, exclusive: polarSandbox },
);
