import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Repos from "@distilled.cloud/github/repos";
import { destroy } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { gh } from "./scope.ts";

const { test } = Test.make({ providers: GitHub.providers() });

const organization = process.env.GITHUB_TEST_OWNER ?? "alchemy-run-test";
if (organization !== "alchemy-run-test" && organization !== "alchemy-run-test-2") {
  throw new Error(
    `Refusing GitHub OrganizationRuleset tests for unauthorized org: ${organization}`,
  );
}

// Organization rulesets need GitHub Team or Enterprise; the test org is on
// GitHub Free. Set GITHUB_TEST_ORG_RULESETS=1 on an entitled org to run the
// lifecycle instead of the entitlement probe.
const entitled = !!process.env.GITHUB_TEST_ORG_RULESETS;

const tags = ["provider:github", "provider:github:organization-ruleset", "live"];

const getOrgRuleset = (rulesetId: number) =>
  gh(Repos.getOrgRuleset({ org: organization, ruleset_id: rulesetId })).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

test.provider.skipIf(entitled)(
  "OrganizationRuleset fails with OrgRulesetsRequireTeamPlan on GitHub Free",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(
          GitHub.OrganizationRuleset("Probe", {
            organization,
            name: `alchemy probe ${stack.stage}`,
            deletion: true,
          }).pipe(destroy()),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "OrgRulesetsRequireTeamPlan" });
      yield* stack.destroy();
    }),
  { tags },
);

test.provider.skipIf(!entitled)(
  "OrganizationRuleset creates, updates and deletes an organization ruleset",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = `alchemy org ruleset ${stack.stage}`;
      // Target repositories that never exist, so the ruleset protects nothing real.
      const pattern = `alchemy-org-ruleset-${stack.stage}-*`.replace(/[^A-Za-z0-9_.*-]/g, "-");
      const deploy = (props: Omit<GitHub.OrganizationRulesetProps, "organization" | "name">) =>
        stack.deploy(
          GitHub.OrganizationRuleset("OrgRuleset", { organization, name, ...props }).pipe(
            destroy(),
          ),
        );

      const created = yield* deploy({
        conditions: {
          refName: { include: ["~DEFAULT_BRANCH"] },
          repositoryName: { include: [pattern] },
        },
        deletion: true,
        nonFastForward: true,
        copilotCodeReview: { reviewOnPush: true },
      });
      expect(created.name).toBe(name);
      const fetched = yield* getOrgRuleset(created.rulesetId);
      expect(fetched?.enforcement).toBe("active");
      expect(fetched?.conditions).toMatchObject({
        ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] },
        repository_name: { include: [pattern], exclude: [] },
      });
      expect(fetched?.rules?.map((rule) => rule.type).sort()).toEqual([
        "copilot_code_review",
        "deletion",
        "non_fast_forward",
      ]);
      expect(
        fetched?.rules?.find((rule) => rule.type === "copilot_code_review")?.parameters,
      ).toEqual({ review_on_push: true, review_draft_pull_requests: false });

      const updated = yield* deploy({
        enforcement: "disabled",
        target: "tag",
        conditions: { repositoryName: { include: [pattern], protected: true } },
        requiredLinearHistory: true,
      });
      expect(updated.rulesetId).toBe(created.rulesetId);
      const afterUpdate = yield* getOrgRuleset(created.rulesetId);
      expect(afterUpdate?.enforcement).toBe("disabled");
      expect(afterUpdate?.target).toBe("tag");
      expect(afterUpdate?.conditions).toMatchObject({
        ref_name: { include: ["~ALL"], exclude: [] },
        repository_name: { include: [pattern], exclude: [], protected: true },
      });
      expect(afterUpdate?.rules?.map((rule) => rule.type)).toEqual(["required_linear_history"]);

      yield* stack.destroy();
      expect(yield* getOrgRuleset(created.rulesetId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);
