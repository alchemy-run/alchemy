import * as GCP from "@alchemy.run/gcp";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import GcpApi from "./fixtures/gcp/api.ts";

const testOptions = {
  providers: Layer.mergeAll(GCP.providers(), Workerd.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdGcp", import.meta.url);

let baseUrl = "";

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker, a Durable Object class and an R2 bucket on two Compute Engine
// VMs running workerd in Docker behind a passthrough load balancer, which
// form a cluster through a Cloud Storage bucket they reach as their
// service account.
describe.skipIf(!!process.env.FAST)(
  "workerd on GCP (Compute Engine, Cloud Storage)",
  { tags: ["provider:workerd", "provider:gcp", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const api = yield* GcpApi;
            return { url: api.url };
          }),
        );
        expect(outputs.url).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:8080$/);
        baseUrl = outputs.url;
        // The VMs load the node image and join the cluster, and the load balancer finds them healthy.
        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error("not ready")),
          ),
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 90 }),
        );
      }),
      { timeout: 1_500_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 900_000 });

    test(
      "one Durable Object counts the calls every VM receives",
      Effect.gen(function* () {
        const counts: number[] = [];
        for (let i = 0; i < 10; i++) {
          counts.push((yield* getJson<{ count: number }>(`${baseUrl}/increment/visits`)).count);
        }
        expect(counts).toEqual(Array.from({ length: 10 }, (_, i) => counts[0]! + i));
      }),
      { timeout: 120_000 },
    );

    test(
      "an R2 object any VM stored is read back from the cluster's bucket",
      Effect.gen(function* () {
        yield* getJson(`${baseUrl}/r2-put/hello.txt?value=hello`);
        for (let i = 0; i < 4; i++) {
          expect(yield* getJson<{ value: string }>(`${baseUrl}/r2-get/hello.txt`)).toEqual({
            value: "hello",
          });
        }
      }),
      { timeout: 120_000 },
    );
  },
);
