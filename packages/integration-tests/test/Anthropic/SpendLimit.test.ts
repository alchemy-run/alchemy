import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";
import { StandingWorkspace } from "./fixtures/standing.ts";

const { test } = Test.make({ providers: Anthropic.providers() });

const tags = ["provider:anthropic", "live"];
const anthropicBeta = ["spend-limit-reads-2026-09-26"];

// Spend limits belong to organizations on a seat-based plan. One billed for
// API usage alone is refused, with a typed error that says so.
const seatBased = !!process.env.ANTHROPIC_TEST_SPEND_LIMITS;

test.provider.skipIf(seatBased)(
  "an API-billed organization is refused with the typed OrganizationTypeNotSupported",
  () =>
    Effect.gen(function* () {
      const listed = yield* organizations.listSpendLimits({ anthropicBeta }).pipe(
        Effect.as("listed"),
        Effect.catchTag("OrganizationTypeNotSupported", (error) => Effect.succeed(error._tag)),
        Anthropic.asAdmin,
      );
      expect(listed).toBe("OrganizationTypeNotSupported");
    }),
  { tags, timeout: 60_000 },
);

test.provider.skipIf(!seatBased)(
  "cap a workspace's monthly spend, change the amount, and remove the cap",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (amount: string) =>
        Effect.gen(function* () {
          const workspace = yield* StandingWorkspace;
          return yield* Anthropic.SpendLimit("Budget", {
            scope: { type: "workspace", workspaceId: workspace.workspaceId },
            amount,
          });
        });

      const limit = yield* stack.deploy(program("500.00"));
      expect(limit.period).toBe("monthly");
      expect(Number(limit.amount)).toBe(500);
      const observed = yield* organizations
        .getSpendLimit({ spend_limit_id: limit.spendLimitId })
        .pipe(Anthropic.asAdmin);
      expect(Number(observed.amount)).toBe(500);

      const plan = yield* stack.plan(program("500.00"));
      expect(plan.resources.Budget?.action).toBe("noop");

      const raised = yield* stack.deploy(program("750.00"));
      expect(raised.spendLimitId).toBe(limit.spendLimitId);
      expect(Number(raised.amount)).toBe(750);

      yield* stack.destroy();
      const gone = yield* organizations.getSpendLimit({ spend_limit_id: limit.spendLimitId }).pipe(
        Effect.map((found) => found.amount === null),
        Effect.catchTag("NotFound", () => Effect.succeed(true)),
        Anthropic.asAdmin,
      );
      expect(gone).toBe(true);
    }),
  { tags, timeout: 120_000, exclusive: "anthropic:standing-workspace" },
);
