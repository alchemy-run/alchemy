import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as ProjectAutomations from "@distilled.cloud/braintrust/project_automations";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

const PAID = process.env.BRAINTRUST_TEST_PAID === "1";

test.provider.skipIf(PAID)(
  "ProjectAutomation create returns typed PaymentRequired on Starter plan",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const project = yield* stack.deploy(
        Braintrust.Project("Proj", { name: testName("auto-probe-proj", stack.stage) }),
      );
      const err = yield* ProjectAutomations.createProjectAutomation({
        project_id: project.id,
        name: "Error Webhook Probe",
        config: {
          event_type: "logs",
          btql_filter: "error IS NOT NULL",
          interval_seconds: 300,
          action: { type: "webhook", url: "https://example.com/webhooks/braintrust" },
        },
      }).pipe(Effect.flip);
      expect(err._tag).toBe("PaymentRequired");
      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-automation", "live"],
    timeout: 60_000,
  },
);

test.provider.skipIf(!PAID)(
  "create, update, and delete a Braintrust ProjectAutomation",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("auto-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectAutomation("Auto", {
            project_id: project.id,
            name: "Error Webhook",
            description: "Initial automation",
            config: {
              event_type: "logs",
              btql_filter: "error IS NOT NULL",
              interval_seconds: 300,
              action: {
                type: "webhook",
                url: "https://example.com/webhooks/braintrust",
              },
            },
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* ProjectAutomations.getProjectAutomationByProjectAutomationId({
        project_automation_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectAutomation("Auto", {
            project_id: project.id,
            name: "Error Webhook",
            description: "Updated automation",
            config: {
              event_type: "logs",
              btql_filter: "error IS NOT NULL",
              interval_seconds: 600,
              action: {
                type: "webhook",
                url: "https://example.com/webhooks/braintrust-v2",
              },
            },
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated automation");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-automation", "live"],
    timeout: 90_000,
  },
);
