import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as serviceusage from "@distilled.cloud/gcp/unstable/serviceusage_v1beta1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// The case lowers a real quota on the shared test project, so it destroys the
// stack in a finalizer: a failed run must not leave the cap in place.
const TEST_SERVICE = "servicemanagement.googleapis.com";
const TEST_METRIC = "servicemanagement.googleapis.com/default_requests";
const TEST_LIMIT = "/min/project";

const listOverrides = (project: string, service: string, metric: string, limit: string) =>
  serviceusage.listServicesConsumerQuotaMetricsLimitsConsumerOverrides
    .pages({
      parent: `projects/${project}/services/${service}/consumerQuotaMetrics/${encodeURIComponent(metric)}/limits/${encodeURIComponent(limit)}`,
    })
    .pipe(
      Stream.flatMap((page) => Stream.fromIterable(page.overrides ?? [])),
      Stream.runCollect,
      Effect.map((items) => Array.from(items)),
      Effect.catchTag("NotFound", () => Effect.succeed([] as serviceusage.QuotaOverride[])),
    );

const findById = (
  project: string,
  service: string,
  metric: string,
  limit: string,
  overrideId: string,
) =>
  listOverrides(project, service, metric, limit).pipe(
    Effect.map((overrides) =>
      overrides.find((item) => item.name?.endsWith(`/consumerOverrides/${overrideId}`)),
    ),
  );

const waitUntilGone = (
  project: string,
  service: string,
  metric: string,
  limit: string,
  overrideId: string,
) =>
  findById(project, service, metric, limit, overrideId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (value) => value === undefined,
      times: 10,
    }),
  );

test.provider(
  "creates, updates in place, looks up, and deletes a consumer quota override",
  (stack) =>
    Effect.gen(function* () {
      const { project } = yield* GcpEnvironment.current;
      yield* stack.destroy();

      // Create
      const created = yield* stack.deploy(
        GCP.ServiceUsage.ConsumerQuotaOverride("DefaultRequestsCap", {
          service: TEST_SERVICE,
          metric: TEST_METRIC,
          limit: TEST_LIMIT,
          overrideValue: 95,
          force: true,
        }),
      );

      expect(created.project).toEqual(project);
      expect(created.service).toEqual(TEST_SERVICE);
      expect(created.metric).toEqual(TEST_METRIC);
      expect(created.limit).toEqual(TEST_LIMIT);
      expect(created.overrideValue).toEqual(95);
      expect(created.dimensions).toEqual({});
      expect(created.overrideId.length).toBeGreaterThan(0);
      expect(created.name).toContain(`/consumerOverrides/${created.overrideId}`);

      const fetchedCreated = yield* findById(
        project,
        TEST_SERVICE,
        TEST_METRIC,
        TEST_LIMIT,
        created.overrideId,
      );
      expect(fetchedCreated).toBeDefined();
      expect(fetchedCreated?.overrideValue).toEqual("95");

      // Lookup by metric/limit (dimensionless) and by overrideId
      yield* expectFound(
        GCP.ServiceUsage.ConsumerQuotaOverride.lookup({
          service: TEST_SERVICE,
          metric: TEST_METRIC,
          limit: TEST_LIMIT,
        }),
        created,
      );
      yield* expectFound(
        GCP.ServiceUsage.ConsumerQuotaOverride.lookup({
          service: TEST_SERVICE,
          metric: TEST_METRIC,
          limit: TEST_LIMIT,
          overrideId: created.overrideId,
        }),
        created,
      );

      // The same value spelled as a string or bigint plans no update
      for (const overrideValue of ["95", 95n] as const) {
        const plan = yield* stack.plan(
          GCP.ServiceUsage.ConsumerQuotaOverride("DefaultRequestsCap", {
            service: TEST_SERVICE,
            metric: TEST_METRIC,
            limit: TEST_LIMIT,
            overrideValue,
            force: true,
          }),
        );
        expect(plan.resources.DefaultRequestsCap?.action).toBe("noop");
      }

      // A fraction, or GCP's admin-only -1 (unlimited), fails the plan
      for (const overrideValue of [9.5, -1]) {
        const invalid = yield* stack
          .plan(
            GCP.ServiceUsage.ConsumerQuotaOverride("DefaultRequestsCap", {
              service: TEST_SERVICE,
              metric: TEST_METRIC,
              limit: TEST_LIMIT,
              overrideValue,
              force: true,
            }),
          )
          .pipe(Effect.flip);
        expect(invalid._tag).toBe("GCP.ServiceUsage.InvalidConsumerQuotaOverrideValue");
      }

      // In-place update of overrideValue
      const updated = yield* stack.deploy(
        GCP.ServiceUsage.ConsumerQuotaOverride("DefaultRequestsCap", {
          service: TEST_SERVICE,
          metric: TEST_METRIC,
          limit: TEST_LIMIT,
          overrideValue: "90",
          force: true,
        }),
      );
      expect(updated.overrideId).toEqual(created.overrideId);
      expect(updated.name).toEqual(created.name);
      expect(updated.overrideValue).toEqual(90);

      const fetchedUpdated = yield* findById(
        project,
        TEST_SERVICE,
        TEST_METRIC,
        TEST_LIMIT,
        updated.overrideId,
      );
      expect(fetchedUpdated).toBeDefined();
      expect(fetchedUpdated?.overrideValue).toEqual("90");

      // Destroy and verify gone
      yield* stack.destroy();
      expect(
        yield* waitUntilGone(project, TEST_SERVICE, TEST_METRIC, TEST_LIMIT, created.overrideId),
      ).toBeUndefined();
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)), logLevel),
  { tags: ["provider:gcp", "provider:gcp:serviceusage", "live"], timeout: 120_000 },
);
