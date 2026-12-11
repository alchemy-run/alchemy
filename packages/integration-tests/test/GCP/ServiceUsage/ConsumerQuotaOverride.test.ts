import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import {
  dimensionsEqual,
  extractOverrideId,
  matchOverride,
  normalizeDimensions,
  normalizeService,
  observedOverrideValue,
} from "@alchemy.run/gcp/ServiceUsage/ConsumerQuotaOverride";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as serviceusage from "@distilled.cloud/gcp/unstable/serviceusage_v1beta1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const TEST_SERVICE = "servicemanagement.googleapis.com";
const TEST_METRIC = "servicemanagement.googleapis.com/default_requests";
const TEST_LIMIT = "/min/project";

const listOverrides = (project: string, service: string, metric: string, limit: string) =>
  serviceusage.listServicesConsumerQuotaMetricsLimitsConsumerOverrides
    .pages({
      service: `projects/${project}/services/${service}`,
      metricId: metric,
      limitId: limit,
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
      overrides.find((item) => extractOverrideId(item.name ?? "") === overrideId),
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

describe("ConsumerQuotaOverride helpers", () => {
  test(
    "extracts server-assigned override IDs from resource names",
    Effect.sync(() => {
      expect(
        extractOverrideId(
          "projects/123/services/compute.googleapis.com/consumerQuotaMetrics/compute.googleapis.com%2Fcpus/limits/%2Fproject%2Fregion/consumerOverrides/4a3f2c1d",
        ),
      ).toEqual("4a3f2c1d");
      expect(
        extractOverrideId(
          "projects/123/services/places.googleapis.com/consumerQuotaMetrics/places.googleapis.com%2Ftext_search_requests/limits/%2Fd%2Fproject/consumerOverrides/override-123/",
        ),
      ).toEqual("override-123");
      expect(extractOverrideId("consumerOverrides/abc")).toEqual("abc");
      expect(
        extractOverrideId(
          "projects/123/services/compute.googleapis.com/consumerQuotaMetrics/compute.googleapis.com%2Fcpus/limits/%2Fproject%2Fregion/adminOverrides/4a3f2c1d",
        ),
      ).toBeUndefined();
      expect(extractOverrideId("projects/123/consumerOverrides/")).toBeUndefined();
      expect(extractOverrideId("projects/123/consumerOverrides/a/b")).toBeUndefined();
      expect(extractOverrideId("4a3f2c1d")).toBeUndefined();
      expect(extractOverrideId("")).toBeUndefined();
    }),
    { tags: ["unit", "provider:gcp", "provider:gcp:serviceusage", "local"] },
  );

  test(
    "normalizes service identifiers",
    Effect.sync(() => {
      expect(normalizeService("compute.googleapis.com")).toEqual("compute.googleapis.com");
      expect(normalizeService("services/compute.googleapis.com")).toEqual("compute.googleapis.com");
      expect(normalizeService("/compute.googleapis.com/")).toEqual("compute.googleapis.com");
      expect(normalizeService("services/places.googleapis.com/")).toEqual("places.googleapis.com");
    }),
    { tags: ["unit", "provider:gcp", "provider:gcp:serviceusage", "local"] },
  );

  test(
    "normalizes and compares dimension maps",
    Effect.sync(() => {
      expect(normalizeDimensions(undefined)).toEqual({});
      expect(normalizeDimensions({})).toEqual({});
      expect(
        Object.keys(normalizeDimensions({ zone: "us-central1-a", region: "us-central1" })),
      ).toEqual(["region", "zone"]);
      expect(normalizeDimensions({ region: "us-central1", ignored: undefined })).toEqual({
        region: "us-central1",
      });

      expect(dimensionsEqual(undefined, undefined)).toBe(true);
      expect(dimensionsEqual(undefined, {})).toBe(true);
      expect(
        dimensionsEqual(
          { region: "us-central1", zone: "us-central1-a" },
          { zone: "us-central1-a", region: "us-central1" },
        ),
      ).toBe(true);
      expect(
        dimensionsEqual({ region: "us-central1", extra: undefined }, { region: "us-central1" }),
      ).toBe(true);
      expect(dimensionsEqual({ region: "us-central1" }, { region: "us-east1" })).toBe(false);
      expect(dimensionsEqual({ region: "us-central1" }, undefined)).toBe(false);
      expect(dimensionsEqual({ region: "us-central1" }, {})).toBe(false);
    }),
    { tags: ["unit", "provider:gcp", "provider:gcp:serviceusage", "local"] },
  );

  test(
    "treats omitted protobuf3 int64 overrideValue as zero",
    Effect.sync(() => {
      expect(observedOverrideValue({ overrideValue: "100" })).toEqual("100");
      expect(observedOverrideValue({ overrideValue: "-1" })).toEqual("-1");
      expect(observedOverrideValue({ overrideValue: "0" })).toEqual("0");
      expect(observedOverrideValue({ overrideValue: undefined })).toEqual("0");
      expect(observedOverrideValue({})).toEqual("0");
    }),
    { tags: ["unit", "provider:gcp", "provider:gcp:serviceusage", "local"] },
  );

  test(
    "matches overrides by ID and dimensions",
    Effect.sync(() => {
      const globalOverride: serviceusage.QuotaOverride = {
        name: "projects/123/services/compute.googleapis.com/consumerQuotaMetrics/compute.googleapis.com%2Fcpus/limits/%2Fproject%2Fregion/consumerOverrides/global-1",
        overrideValue: "50",
      };
      const regionalOverride: serviceusage.QuotaOverride = {
        name: "projects/123/services/compute.googleapis.com/consumerQuotaMetrics/compute.googleapis.com%2Fcpus/limits/%2Fproject%2Fregion/consumerOverrides/regional-1",
        overrideValue: "16",
        dimensions: { region: "us-central1" },
      };
      const overrides = [globalOverride, regionalOverride];

      // Dimensionless match
      expect(matchOverride(overrides, { dimensions: {} })).toEqual(globalOverride);
      expect(matchOverride(overrides, {})).toEqual(globalOverride);

      // Dimension-scoped match
      expect(matchOverride(overrides, { dimensions: { region: "us-central1" } })).toEqual(
        regionalOverride,
      );
      expect(matchOverride(overrides, { dimensions: { region: "us-east1" } })).toBeUndefined();

      // Exact lookup by overrideId ignores unset dimensions and does not fall back when missing
      expect(matchOverride(overrides, { overrideId: "regional-1", exactOverrideId: true })).toEqual(
        regionalOverride,
      );
      expect(
        matchOverride(overrides, { overrideId: "missing-id", exactOverrideId: true }),
      ).toBeUndefined();
      expect(
        matchOverride(overrides, {
          overrideId: "regional-1",
          dimensions: { region: "us-east1" },
          exactOverrideId: true,
        }),
      ).toBeUndefined();

      // Cached overrideId falls back to matching by dimensions when recreated out-of-band
      expect(
        matchOverride(overrides, {
          overrideId: "stale-id",
          dimensions: { region: "us-central1" },
        }),
      ).toEqual(regionalOverride);
    }),
    { tags: ["unit", "provider:gcp", "provider:gcp:serviceusage", "local"] },
  );
});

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
          overrideValue: "95",
          force: true,
        }),
      );

      expect(created.project).toEqual(project);
      expect(created.service).toEqual(TEST_SERVICE);
      expect(created.metric).toEqual(TEST_METRIC);
      expect(created.limit).toEqual(TEST_LIMIT);
      expect(created.overrideValue).toEqual("95");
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
      expect(observedOverrideValue(fetchedCreated!)).toEqual("95");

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

      // Idempotent redeploy
      const redeployed = yield* stack.deploy(
        GCP.ServiceUsage.ConsumerQuotaOverride("DefaultRequestsCap", {
          service: TEST_SERVICE,
          metric: TEST_METRIC,
          limit: TEST_LIMIT,
          overrideValue: "95",
          force: true,
        }),
      );
      expect(redeployed.overrideId).toEqual(created.overrideId);
      expect(redeployed.name).toEqual(created.name);
      expect(redeployed.overrideValue).toEqual("95");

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
      expect(updated.overrideValue).toEqual("90");

      const fetchedUpdated = yield* findById(
        project,
        TEST_SERVICE,
        TEST_METRIC,
        TEST_LIMIT,
        updated.overrideId,
      );
      expect(fetchedUpdated).toBeDefined();
      expect(observedOverrideValue(fetchedUpdated!)).toEqual("90");

      // Destroy and verify gone
      yield* stack.destroy();
      expect(
        yield* waitUntilGone(project, TEST_SERVICE, TEST_METRIC, TEST_LIMIT, created.overrideId),
      ).toBeUndefined();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:serviceusage", "live"], timeout: 120_000 },
);
