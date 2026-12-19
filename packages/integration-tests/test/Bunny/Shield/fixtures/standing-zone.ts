import * as Bunny from "@alchemy.run/bunny";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";

/**
 * Name of the one pull zone whose Shield zone the Advanced suites put on the
 * paid plan. A constant, not derived from the stage: bunny.net bills the
 * plan per zone, so every user, worktree and run shares this zone instead of
 * subscribing its own.
 */
export const PULL_ZONE = "alchemy-test-shield-advanced";

/** The standing pull zone: adopted by name, and kept when a stack that declares it is destroyed. */
export const standingSite = Bunny.CDN.PullZone("ShieldAdvancedSite", {
  name: PULL_ZONE,
  originUrl: "https://example.com",
}).pipe(adopt(true), RemovalPolicy.retain());

/**
 * The standing pull zone's Shield zone, on the Advanced plan unless `plan`
 * says otherwise. It is retained too: a stack that declares it forgets it
 * when it is destroyed and changes nothing, so the zone and its plan last
 * until the suite's last case and its `afterAll` end the plan.
 */
export const standingZone = (
  props: Omit<Bunny.Shield.ZoneProps, "pullZoneId" | "plan"> = {},
  plan: Bunny.Shield.ShieldPlan = "advanced",
) =>
  Effect.gen(function* () {
    const cdn = yield* standingSite;
    return yield* Bunny.Shield.Zone("ShieldAdvancedZone", {
      pullZoneId: cdn.pullZoneId,
      plan,
      ...props,
    }).pipe(RemovalPolicy.retain());
  });
