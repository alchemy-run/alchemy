import * as Kubernetes from "@alchemy.run/kubernetes";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { nodePortUrl } from "../Kubernetes/fixtures/kind.ts";
import KubeApi from "./fixtures/kube/api.ts";
import { API_NODE_PORT, Default, Kind } from "./fixtures/kube/cluster.ts";

const testOptions = { providers: Layer.mergeAll(Kubernetes.providers(), Workerd.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdKubernetes", import.meta.url);

// The Worker's node port is on a host port kind picks, read from the deploy.
let baseUrl = "";

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker, a Durable Object class and a KV namespace on two workerd pods
// of a local kind cluster, which form a cluster through a store on the
// same Kubernetes cluster.
describe.skipIf(!!process.env.FAST)(
  "workerd on Kubernetes",
  { tags: ["provider:workerd", "provider:kubernetes", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const cluster = yield* Kind;
            const api = yield* KubeApi;
            return { url: api.url, ports: cluster.ports };
          }).pipe(Effect.provide(Default)),
        );
        // Inside the cluster, the Worker is at its Service's name.
        expect(outputs.url).toMatch(/-workers\.default\.svc\.cluster\.local:30688$/);
        baseUrl = nodePortUrl(outputs.ports, API_NODE_PORT);
        // The pods join the cluster, and the Service starts routing to them.
        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error("not ready")),
          ),
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 80 }),
        );
      }),
      { timeout: 900_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 600_000 });

    test(
      "one Durable Object counts the calls every pod receives",
      Effect.gen(function* () {
        const counts: number[] = [];
        for (let i = 0; i < 12; i++) {
          counts.push((yield* getJson<{ count: number }>(`${baseUrl}/increment/visits`)).count);
        }
        expect(counts).toEqual(Array.from({ length: 12 }, (_, i) => counts[0]! + i));
      }),
      { timeout: 120_000 },
    );

    test(
      "a KV namespace returns what any pod wrote",
      Effect.gen(function* () {
        yield* getJson(`${baseUrl}/kv-put/user-42?value=signed-in`);
        for (let i = 0; i < 4; i++) {
          expect(yield* getJson<{ value: string }>(`${baseUrl}/kv-get/user-42`)).toEqual({
            value: "signed-in",
          });
        }
      }),
      { timeout: 60_000 },
    );
  },
);
