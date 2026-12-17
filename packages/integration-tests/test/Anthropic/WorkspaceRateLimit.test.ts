import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { StandingWorkspace } from "./fixtures/standing.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "provider:anthropic:workspace", "live"];

/**
 * Waits for the ceilings the workspace sets itself on one organization rate
 * limit to be `expected`: a read just after a write can still show the old
 * ones.
 */
const settled = (workspaceId: string, rateLimitId: string, expected: Record<string, number>) =>
  ownLimits(workspaceId, rateLimitId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (limits) => JSON.stringify(sorted(limits)) === JSON.stringify(sorted(expected)),
      times: 20,
    }),
  );

const sorted = (limits: Record<string, number>) =>
  Object.fromEntries(Object.entries(limits).sort(([a], [b]) => a.localeCompare(b)));

/** The ceilings the workspace sets itself on one organization rate limit. */
const ownLimits = (workspaceId: string, rateLimitId: string) =>
  organizations.getWorkspaceRateLimits
    .items({ workspace_id: workspaceId, include_inherited: true })
    .pipe(
      Stream.filter((limit) => limit.rate_limit_id === rateLimitId),
      Stream.runCollect,
      Effect.map((limits) =>
        Object.fromEntries(
          Array.from(limits)
            .flatMap((limit) => limit.limits)
            .filter((value) => value.source.type === "workspace")
            .map((value) => [value.type, value.value]),
        ),
      ),
      Anthropic.asAdmin,
    );

test.provider(
  "limit a workspace's use of a model, change the limit, and hand it back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (limits: Anthropic.WorkspaceRateLimitValues) =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          const limit = yield* Anthropic.WorkspaceRateLimit("Haiku", {
            workspace: workspace.workspaceId,
            model: "claude-haiku-4-5",
            limits,
          });
          return { workspaceId: workspace.workspaceId, limit };
        });

      const set = yield* stack.deploy(
        program({ requestsPerMinute: 40, outputTokensPerMinute: 9000 }),
      );
      expect(set.limit.rateLimitId).toMatch(/^rlt_/);
      expect(set.limit.models).toContain("claude-haiku-4-5");
      expect(set.limit.limits).toEqual({ requestsPerMinute: 40, outputTokensPerMinute: 9000 });
      const desired = { requests_per_minute: 40, output_tokens_per_minute: 9000 };
      expect(yield* settled(set.workspaceId, set.limit.rateLimitId, desired)).toEqual(desired);

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(
        program({ requestsPerMinute: 40, outputTokensPerMinute: 9000 }),
      );
      expect(plan.resources.Haiku?.action).toBe("noop");

      // One ceiling changed, one dropped: the dropped one is the organization's again.
      const changed = yield* stack.deploy(program({ requestsPerMinute: 30 }));
      expect(changed.limit.limits).toEqual({ requestsPerMinute: 30 });
      expect(
        yield* settled(set.workspaceId, set.limit.rateLimitId, { requests_per_minute: 30 }),
      ).toEqual({ requests_per_minute: 30 });

      yield* stack.destroy();
      expect(yield* settled(set.workspaceId, set.limit.rateLimitId, {})).toEqual({});
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:standing-workspace" },
);
