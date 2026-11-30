import * as Cluster from "@alchemy.run/effect-cluster";
import * as Railway from "@alchemy.run/railway";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { railwayApi } from "../Railway/limit.ts";
import { conformanceTests, NotReady, waitForReady } from "./conformance.ts";
import ReplicasFront from "./fixtures/railway-replicas/front.ts";
import OneLive from "./fixtures/railway-replicas/one-live.ts";
import type { Replicas } from "./fixtures/railway-replicas/replica.ts";
import ThreeLive from "./fixtures/railway-replicas/three-live.ts";
import Front from "./fixtures/railway/front.ts";
import { Lives } from "./fixtures/railway/index.ts";
import { scheduledConformanceTests } from "./scheduled-conformance.ts";
import { workflowConformanceTests } from "./workflow-conformance.ts";

const testOptions = { providers: Layer.mergeAll(Railway.providers(), Cluster.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "ClusterRailway", import.meta.url);

let baseUrl = "";

// The Effect Cluster conformance cases, against Railway Postgres and a
// runner Service per pool, called from a public Railway Service through the
// gateways on the project's private network.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Railway (Railway Postgres, Railway Service runners)",
  { tags: ["provider:cluster", "provider:railway", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* sharedStack.destroy();
        const { url } = yield* sharedStack.deploy(
          Effect.gen(function* () {
            const front = yield* Front;
            return { url: front.url };
          }).pipe(Effect.provide(Lives)),
        );
        expect(url).toBeTruthy();
        baseUrl = String(url).replace(/\/+$/, "");
        yield* waitForReady(baseUrl);
      }),
      // Only deploy and destroy drive Railway's API. The cases call the front.
      { timeout: 1_800_000, exclusive: railwayApi },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), {
      timeout: 1_200_000,
      exclusive: railwayApi,
    });

    conformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    workflowConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
    scheduledConformanceTests(test as never, { baseUrl: () => baseUrl, kind: "live" });
  },
);

const replicasStack = Core.scratchStack(testOptions, "ClusterRailwayReplicas", import.meta.url);
let replicasUrl = "";

/** The pool at a replica count, with its front, deployed. */
const deployReplicas = (live: Layer.Layer<Replicas, never, any>) =>
  replicasStack
    .deploy(
      Effect.gen(function* () {
        const front = yield* ReplicasFront;
        return { url: front.url };
      }).pipe(Effect.provide(live)),
    )
    .pipe(
      Effect.tap(({ url }) =>
        Effect.suspend(() => {
          replicasUrl = String(url).replace(/\/+$/, "");
          return untilAnswered<unknown>("/ready", 120);
        }),
      ),
    );

/** GET a front route and decode its JSON; a non-200 answer fails. */
const call = <T>(path: string) =>
  HttpClient.get(`${replicasUrl}${path}`).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.flatMap(response.text, (body) =>
            Effect.fail(
              new NotReady({ detail: `${path}: ${response.status} ${body.slice(0, 300)}` }),
            ),
          ),
    ),
    Effect.timeout("20 seconds"),
  );

/** Call until it answers, for at most `seconds`. */
const untilAnswered = <T>(path: string, seconds: number) =>
  call<T>(path).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: seconds }));

type WhereShape = { service: string; replica: string };

/** Where each of `n` fresh entity ids runs. */
const placements = (prefix: string, n: number) =>
  Effect.forEach(
    Array.from({ length: n }, (_, i) => `${prefix}-${i}`),
    (id) =>
      Effect.map(untilAnswered<WhereShape>(`/where/${id}`, 120), (where) => ({ id, ...where })),
    { concurrency: 6 },
  );

/** Placements of `n` fresh ids, once they run on exactly `replicas` replicas none of `retired`. */
const settledPlacements = (n: number, replicas: number, retired: ReadonlySet<string>) =>
  Effect.suspend(() => placements(`settled-${Date.now()}`, n)).pipe(
    Effect.filterOrFail(
      (all) =>
        new Set(all.map((p) => p.replica)).size === replicas &&
        all.every((p) => !retired.has(p.replica)),
      (all) =>
        new NotReady({
          detail: `entities on ${[...new Set(all.map((p) => p.replica))].join(", ")}`,
        }),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
  );

// One pool as replicas of one Railway Service, in one shard group on one
// Postgres: one runner, scaled to three in place, then back to one.
describe.skipIf(!!process.env.FAST)(
  "Effect Cluster on Railway replicas (one Service, one shard group)",
  { tags: ["provider:cluster", "provider:railway", "live"] },
  () => {
    let service = "";
    /** Every replica that has run the pool's entities. */
    const seen = new Set<string>();

    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* replicasStack.destroy();
        yield* deployReplicas(OneLive);
      }),
      { timeout: 1_800_000, exclusive: railwayApi },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(replicasStack.destroy(), {
      timeout: 1_200_000,
      exclusive: railwayApi,
    });

    test(
      "one replica runs every entity of the pool",
      Effect.gen(function* () {
        const placed = yield* settledPlacements(12, 1, new Set());
        service = placed[0]!.service;
        for (const p of placed) seen.add(p.replica);
      }),
      { timeout: 300_000 },
    );

    test(
      "the pool scales from one replica to three in place, each holding shards of its own",
      Effect.gen(function* () {
        const before = new Set(seen);
        yield* deployReplicas(ThreeLive);
        // Railway replaces every replica when the count changes. Runners
        // sharing an address would leave one holding every shard.
        const placed = yield* settledPlacements(30, 3, before);
        expect(new Set(placed.map((p) => p.service))).toEqual(new Set([service]));
        for (const p of placed) seen.add(p.replica);
      }),
      { timeout: 1_800_000, exclusive: railwayApi },
    );

    test(
      "the pool scales from three replicas to one in place: same Service, same database",
      Effect.gen(function* () {
        const id = `scale-${Date.now()}`;
        expect((yield* untilAnswered<{ value: number }>(`/credit/${id}/tx1/5`, 120)).value).toBe(5);
        expect((yield* call<{ value: number }>(`/credit/${id}/tx2/7`)).value).toBe(12);
        const before = new Set(seen);
        for (const p of yield* placements(`before-${Date.now()}`, 12)) before.add(p.replica);
        yield* deployReplicas(OneLive);
        const placed = yield* settledPlacements(12, 1, before);
        expect(placed[0]!.service).toBe(service);
        // Sent again, tx2 answers its stored reply, 12: the database is the
        // same one. Run again on a new runner's fresh balance, it would answer 7.
        expect((yield* untilAnswered<{ value: number }>(`/credit/${id}/tx2/7`, 120)).value).toBe(
          12,
        );
      }),
      { timeout: 1_800_000, exclusive: railwayApi },
    );
  },
);
