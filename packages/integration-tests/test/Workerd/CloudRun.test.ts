import * as GCP from "@alchemy.run/gcp";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import type { DestroyError } from "alchemy/Apply";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import CloudRunApi from "./fixtures/cloud-run/api.ts";

const testOptions = {
  providers: Layer.mergeAll(GCP.providers(), Workerd.providers()),
};
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdCloudRun", import.meta.url);

// Cloud Run keeps the addresses it reserved in a subnet (`serverless-ipv4-*`)
// for up to 1-2 hours after the worker pool and the fronts are deleted, and
// the subnet cannot be deleted until they are released. Only that documented
// hold is tolerated: it fails the subnet's delete and skips the network's,
// and the stack's durable state lets a later run finish it.
// https://cloud.google.com/run/docs/configuring/vpc-direct-vpc
const HELD_BY_CLOUD_RUN = /already being used by \S+\/addresses\/serverless-ipv4-/;

/** Whether a failed destroy is only the documented hold on the subnet. */
const onlyHeldByCloudRun = (error: DestroyError) =>
  error.failures.every(
    (failure) =>
      failure.resourceType === "GCP.Compute.Subnetwork" &&
      HELD_BY_CLOUD_RUN.test(Cause.pretty(failure.cause)),
  ) && error.blocked.every((blocked) => blocked.resourceType === "GCP.Compute.Network");

const destroyStack = stack.destroy().pipe(
  // The harness types a destroy's failure as unknown: match it by its tag.
  Effect.catch((error: unknown) =>
    Predicate.isTagged(error, "DestroyError") && onlyHeldByCloudRun(error as DestroyError)
      ? Effect.void
      : Effect.fail(error),
  ),
);

let baseUrl = "";

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker, a Durable Object class and an R2 bucket on two instances of a
// Cloud Run worker pool, which form a cluster over a VPC network through a
// Cloud Storage bucket they reach as their service account. The Worker is
// reached through its front, a Cloud Run service that forwards to them.
describe.skipIf(!!process.env.FAST)(
  "workerd on GCP (Cloud Run worker pool, Cloud Storage)",
  { tags: ["provider:workerd", "provider:gcp", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* destroyStack;
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const api = yield* CloudRunApi;
            return { url: api.url };
          }),
        );
        expect(outputs.url).toMatch(/^https:\/\/.+\.run\.app$/);
        baseUrl = outputs.url;
        // The instances join the cluster and list themselves for the front.
        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error("not ready")),
          ),
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 90 }),
        );
      }),
      { timeout: 1_500_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(destroyStack, { timeout: 900_000 });

    test(
      "one Durable Object counts the calls every instance receives",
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
      "an R2 object any instance stored is read back from the cluster's bucket",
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

    test(
      "both instances answer through the Worker's front",
      Effect.gen(function* () {
        const nodes = new Set<string>();
        // The front picks a listed instance for each request.
        yield* getJson<{ node: string }>(`${baseUrl}/node`).pipe(
          Effect.tap(({ node }) => Effect.sync(() => nodes.add(node))),
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: () => nodes.size === 2,
            times: 120,
          }),
        );
        expect(nodes.size).toBe(2);
      }),
      { timeout: 120_000 },
    );

    test(
      "a Durable Object holds a WebSocket opened through the front",
      Effect.gen(function* () {
        const messages = yield* Effect.callback<string[], Error>((resume) => {
          const received: string[] = [];
          const socket = new WebSocket(`${baseUrl.replace("https", "wss")}/socket/room`);
          socket.addEventListener("message", (event) => {
            received.push(String(event.data));
            if (received.length === 1) socket.send("ping");
            if (received.length === 2) {
              socket.close();
              resume(Effect.succeed(received));
            }
          });
          socket.addEventListener("error", () => resume(Effect.fail(new Error("socket failed"))));
          return Effect.sync(() => socket.close());
        });
        expect(messages).toEqual(["welcome", "echo ping"]);
      }),
      { timeout: 60_000 },
    );
  },
);
