import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Hetzner from "@alchemy.run/hetzner";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import HetznerApi from "./fixtures/hetzner/api.ts";

const testOptions = {
  providers: Layer.mergeAll(Hetzner.providers(), Cloudflare.providers(), Workerd.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdHetzner", import.meta.url);

let baseUrl = "";

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker, a Durable Object class and an R2 bucket on two Hetzner Servers
// running workerd in Docker, which form a cluster over a private Network
// through a Cloudflare R2 bucket.
describe.skipIf(!!process.env.FAST)(
  "workerd on Hetzner (Servers, R2)",
  { tags: ["provider:workerd", "provider:hetzner", "provider:cloudflare", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const api = yield* HetznerApi;
            return { url: api.url };
          }),
        );
        expect(outputs.url).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:8080$/);
        baseUrl = outputs.url;
        // The Servers install Docker, pull the node image and join the cluster.
        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error("not ready")),
          ),
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 60 }),
        );
      }),
      { timeout: 1_500_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 600_000 });

    test(
      "one Durable Object counts its calls, wherever it runs",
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
      "an R2 object a node stored is read back from the cluster's bucket",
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
