import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Workerd from "@alchemy.run/workerd";
import * as elbv2 from "@distilled.cloud/aws/elastic-load-balancing-v2";
import * as s3 from "@distilled.cloud/aws/s3";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import AwsApi from "./fixtures/aws/api.ts";
import { Default } from "./fixtures/aws/cluster.ts";

const testOptions = { providers: Layer.mergeAll(AWS.providers(), Workerd.providers()) };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "WorkerdAws", import.meta.url);

let baseUrl = "";

/** Out-of-band reads run with the AWS credentials and region the stack deploys with. */
const aws = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Core.withProviders(effect, testOptions, stack.name);

/** The attributes of every resource of `type` in the stack's state. */
const attributesOf = <A>(type: string) =>
  Effect.gen(function* () {
    const state = yield* yield* State.State;
    const at = { stack: stack.name, stage: stack.stage };
    const found: A[] = [];
    for (const fqn of yield* state.list(at)) {
      const row = yield* state.get({ ...at, fqn });
      if (State.isResourceState(row) && row.resourceType === type && row.attr) {
        found.push(row.attr as A);
      }
    }
    return found;
  }).pipe(Effect.provide(stack.state));

/** The name of the S3 bucket the pool keeps its cluster's state in, from the stack's state. */
const clusterBucket = Effect.gen(function* () {
  const [bucket] = yield* attributesOf<{ bucketName: string }>("AWS.S3.Bucket");
  if (bucket === undefined) return yield* Effect.die(new Error("the stack has no S3 bucket"));
  return bucket.bucketName;
});

const getJson = <T>(url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? (response.json as Effect.Effect<T, unknown>)
        : Effect.fail(new Error(`${url} answered ${response.status}`)),
    ),
  );

// A Worker, a Durable Object class and an R2 bucket on two workerd tasks on
// ECS Fargate, which form a cluster through an S3 bucket they reach as
// their task role.
describe.skipIf(!!process.env.FAST)(
  "workerd on AWS (ECS, S3)",
  { tags: ["provider:workerd", "provider:aws", "live"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const outputs = yield* stack.deploy(
          Effect.gen(function* () {
            const api = yield* AwsApi;
            return { url: api.url };
          }),
        );
        expect(outputs.url).toMatch(/^http:\/\/.+\.elb\..+\.amazonaws\.com:8080$/);
        baseUrl = outputs.url;
        // The load balancer's name resolves, and its targets become healthy.
        yield* HttpClient.get(`${baseUrl}/ready`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error("not ready")),
          ),
          Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 60 }),
        );
      }),
      { timeout: 1_500_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 900_000 });

    test(
      "one Durable Object counts the calls every task receives",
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
      "the tasks keep the cluster's state in the pool's S3 bucket, as their role",
      Effect.gen(function* () {
        yield* getJson(`${baseUrl}/r2-put/hello.txt?value=hello`);
        expect(yield* getJson<{ value: string }>(`${baseUrl}/r2-get/hello.txt`)).toEqual({
          value: "hello",
        });
        // Out of band: each task's lease, and the R2 object, are in the bucket.
        const bucket = yield* clusterBucket;
        const listed = yield* aws(s3.listObjectsV2({ Bucket: bucket, MaxKeys: 1000 }));
        const all = (listed.Contents ?? []).map((object) => object.Key ?? "");
        expect(
          all.filter((key) => /\/v1\/nodes\/.+\.json$/.test(key)).length,
        ).toBeGreaterThanOrEqual(2);
        expect(all.some((key) => key.endsWith("/hello.txt"))).toBe(true);
      }),
      { timeout: 120_000 },
    );

    test(
      "the load balancer drains a leaving task for 30 seconds, not 300",
      Effect.gen(function* () {
        const groups = yield* attributesOf<{ targetGroupArn: string }>("AWS.ELBv2.TargetGroup");
        // One for the Worker, one for the pool's admin Worker.
        expect(groups.length).toBe(2);
        for (const { targetGroupArn } of groups) {
          const { Attributes } = yield* aws(
            elbv2.describeTargetGroupAttributes({ TargetGroupArn: targetGroupArn }),
          );
          const delay = Attributes?.find(
            (attribute) => attribute.Key === "deregistration_delay.timeout_seconds",
          );
          expect(delay?.Value).toBe("30");
        }
      }),
      { timeout: 60_000 },
    );
  },
);
