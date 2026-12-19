import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";

/**
 * The pull zone an Advanced case protects. Its name is generated from the
 * stack, stage and id, so each case, user and worktree has its own, created
 * and deleted with the case's stack.
 */
export const AdvancedSite = Bunny.CDN.PullZone("ShieldAdvancedSite", {
  originUrl: "https://example.com",
});

/**
 * The pull zone's Shield zone on the Advanced plan. bunny.net bills the plan
 * by the second a zone is on it; destroying the stack puts the zone back on
 * Basic and then deletes the pull zone, which ends it.
 */
export const advancedZone = (props: Omit<Bunny.Shield.ZoneProps, "pullZoneId" | "plan"> = {}) =>
  Effect.gen(function* () {
    const cdn = yield* AdvancedSite;
    return yield* Bunny.Shield.Zone("ShieldAdvancedZone", {
      pullZoneId: cdn.pullZoneId,
      plan: "advanced",
      ...props,
    });
  });
