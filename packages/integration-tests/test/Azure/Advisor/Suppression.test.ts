import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as advisor from "@distilled.cloud/azure/advisor";
import * as resources from "@distilled.cloud/azure/resources";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: Azure.providers() });

const tags = ["provider:azure", "provider:azure:advisor", "live"];

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

/**
 * Advisor generates recommendations itself and resolves them when their
 * condition stops holding (another suite's Service Health alert resolves the
 * subscription's "create Service Health alerts"), so the test takes them as
 * candidates, subscription-scope first, in a stable order. Security
 * recommendations cannot be suppressed (Defender for Cloud owns them).
 */
const candidateRecommendations = Effect.gen(function* () {
  const { subscriptionId } = yield* Azure.AzureEnvironment.current;
  const subscription = `/subscriptions/${subscriptionId}`;
  const page = yield* advisor.ListRecommendations({ subscriptionId });
  // Advisor keeps listing recommendations on resource groups deleted since.
  const groups = new Set(
    Array.from(
      yield* Stream.runCollect(resources.ListResourceGroups.items({ subscriptionId })),
    ).map((group) => group.name?.toLowerCase()),
  );
  const standing = (resourceUri: string) => {
    const group = /^\/subscriptions\/[^/]+\/resourcegroups\/([^/]+)/i.exec(resourceUri)?.[1];
    return group === undefined || groups.has(group.toLowerCase());
  };
  return (page.value ?? [])
    .flatMap((rec) => {
      const resourceUri = rec.properties?.resourceMetadata?.resourceId;
      return rec.name === undefined ||
        resourceUri === undefined ||
        rec.properties?.category === "Security" ||
        !standing(resourceUri)
        ? []
        : [{ resourceUri, recommendationId: rec.name }];
    })
    .sort(
      (a, b) =>
        Number(b.resourceUri.toLowerCase() === subscription) -
          Number(a.resourceUri.toLowerCase() === subscription) ||
        a.recommendationId.localeCompare(b.recommendationId),
    );
});

const getSuppression = (resourceUri: string, recommendationId: string, name: string) =>
  advisor.GetSuppression({ resourceUri, recommendationId, name });

const waitGone = <A, R>(get: Effect.Effect<A, advisor.GetSuppressionError, R>) =>
  get.pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "gone",
      times: 20,
    }),
  );

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** Milliseconds in an Advisor `ttl` (`d.hh:mm:ss[.fffffff]` or `hh:mm:ss[.fffffff]`). */
const ttlMs = (ttl: string | undefined) => {
  const match = /^(?:(\d+)\.)?(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(ttl ?? "");
  if (match === null) return Number.NaN;
  const [, days, hours, minutes, seconds] = match;
  return (
    ((Number(days ?? "0") * 24 + Number(hours)) * 60 + Number(minutes)) * MINUTE +
    Number(seconds) * 1000
  );
};

const program = (props: {
  resourceUri: string;
  recommendationId: string;
  ttl?: string;
  name?: string;
}) =>
  Effect.gen(function* () {
    const suppression = yield* Azure.Advisor.Suppression("Snooze", {
      resourceUri: props.resourceUri,
      recommendationId: props.recommendationId,
      ttl: props.ttl,
      name: props.name,
    });
    return { suppression };
  });

// Free: suppressions are metadata on existing recommendations. Gated: the
// test can't create a recommendation (Advisor refreshes them over hours),
// and on the shared testing subscription every one it lists either belongs
// to a resource group another suite already deleted or is resolved by the
// time it is suppressed (`AdvisorRecommendationResolved`; the
// subscription's one recommendation tracks the unmanaged VNet count, which
// other suites keep changing). Set AZURE_TEST_ADVISOR=1 on a subscription
// with standing recommendations.
test.provider.skipIf(!process.env.AZURE_TEST_ADVISOR)(
  "snooze, extend, dismiss, replace, and delete an Advisor suppression",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Create: snooze for one day, on the first candidate that still
      // stands when it is suppressed.
      const candidates = yield* candidateRecommendations;
      expect(candidates.length).toBeGreaterThanOrEqual(1);
      const snooze = (candidate: (typeof candidates)[number]) =>
        stack
          .deploy(program({ ...candidate, ttl: "1.00:00:00" }))
          .pipe(Effect.map((deployed) => ({ ...candidate, deployed })));
      const {
        resourceUri: scope,
        recommendationId: first,
        deployed: created,
      } = yield* candidates.slice(1, 10).reduce(
        (attempt, candidate) =>
          attempt.pipe(
            // Resolved, or its resource deleted since Advisor listed it.
            Effect.catchTag(
              ["AdvisorRecommendationResolved", "ResourceGroupNotFound", "ResourceNotFound"],
              () => stack.destroy().pipe(Effect.andThen(snooze(candidate))),
            ),
          ),
        snooze(candidates[0]!),
      );
      const name = created.suppression.name;
      expect(created.suppression.recommendationId).toEqual(first);
      expect(created.suppression.ttl).toEqual("1.00:00:00");
      const observed = yield* getSuppression(scope, first, name);
      expect(observed.properties?.suppressionId).toEqual(created.suppression.suppressionId);
      // Advisor reports the time left, counting down from the configured ttl.
      const firstLeft = ttlMs(observed.properties?.ttl);
      expect(DAY - firstLeft).toBeGreaterThanOrEqual(0);
      expect(DAY - firstLeft).toBeLessThan(10 * MINUTE);

      // Redeploying the same ttl does not restart the snooze.
      yield* stack.deploy(
        program({ resourceUri: scope, recommendationId: first, ttl: "1.00:00:00" }),
      );
      const unchanged = yield* getSuppression(scope, first, name);
      expect(ttlMs(unchanged.properties?.ttl)).toBeLessThan(firstLeft);

      // In place: extend the snooze.
      const extended = yield* stack.deploy(
        program({ resourceUri: scope, recommendationId: first, ttl: "2.00:00:00" }),
      );
      expect(extended.suppression.suppressionResourceId).toEqual(
        created.suppression.suppressionResourceId,
      );
      expect(extended.suppression.ttl).toEqual("2.00:00:00");
      const reobserved = yield* getSuppression(scope, first, name);
      const secondLeft = ttlMs(reobserved.properties?.ttl);
      expect(2 * DAY - secondLeft).toBeGreaterThanOrEqual(0);
      expect(2 * DAY - secondLeft).toBeLessThan(10 * MINUTE);

      // In place: dismiss with no expiry.
      const dismissed = yield* stack.deploy(
        program({ resourceUri: scope, recommendationId: first }),
      );
      expect(dismissed.suppression.suppressionResourceId).toEqual(
        created.suppression.suppressionResourceId,
      );
      expect(dismissed.suppression.ttl).toBeUndefined();
      const dismissedObserved = yield* getSuppression(scope, first, name);
      expect(dismissedObserved.properties?.ttl).toEqual("");

      // Replacement: a new name; the old suppression is deleted.
      const renamed = `alchemy-${stack.stage}-snooze`.replace(/[^A-Za-z0-9-]/g, "-");
      const replaced = yield* stack.deploy(
        program({ resourceUri: scope, recommendationId: first, ttl: "1.00:00:00", name: renamed }),
      );
      expect(replaced.suppression.name).toEqual(renamed);
      expect(yield* waitGone(getSuppression(scope, first, name))).toEqual("gone");
      const moved = yield* getSuppression(scope, first, renamed);
      expect(moved.properties?.suppressionId).toEqual(replaced.suppression.suppressionId);
      expect(replaced.suppression.suppressionId).not.toEqual(created.suppression.suppressionId);

      yield* stack.destroy();
      expect(yield* waitGone(getSuppression(scope, first, replaced.suppression.name))).toEqual(
        "gone",
      );
    }).pipe(logLevel),
  { tags, timeout: 600_000 },
);
