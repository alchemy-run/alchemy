import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as deployments from "@distilled.cloud/anthropic/unstable/beta_deployments";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

// The deployment is never run: its schedule fires once a year and no test
// calls `runDeploymentNow`, so the suite starts no sessions.
test.provider(
  "create, schedule, pause, follow the agent's version, and archive a deployment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: {
        system: string;
        deployment: Partial<Anthropic.DeploymentProps>;
      }) =>
        Effect.gen(function* () {
          const agent = yield* Anthropic.Agent("Reporter", {
            model: "claude-haiku-4-5",
            system: options.system,
          });
          const environment = yield* Anthropic.Environment("Sandbox", {});
          const vault = yield* Anthropic.Vault("Team", {});
          const store = yield* Anthropic.MemoryStore("Notes", {});
          const deployment = yield* Anthropic.Deployment("Report", {
            agent: { id: agent.agentId, version: agent.version },
            environment: environment.environmentId,
            vaults: [vault.vaultId],
            resources: [
              { type: "memory_store", memoryStoreId: store.memoryStoreId, access: "read_only" },
            ],
            initialEvents: [
              { type: "user.message", content: [{ type: "text", text: "Write the report." }] },
            ],
            ...options.deployment,
          });
          return { agent, environment, vault, store, deployment };
        });

      const manual = { system: "You write reports.", deployment: { metadata: { team: "agents" } } };
      const created = yield* stack.deploy(program(manual));
      expect(created.deployment.agentId).toBe(created.agent.agentId);
      expect(created.deployment.agentVersion).toBe(1);
      expect(created.deployment.status).toBe("active");
      const observed = yield* deployments.getDeployment({
        deployment_id: created.deployment.deploymentId,
        anthropicBeta,
      });
      expect(observed.environment_id).toBe(created.environment.environmentId);
      expect(observed.vault_ids).toEqual([created.vault.vaultId]);
      expect(observed.schedule).toBeNull();
      expect(observed.resources).toMatchObject([
        { type: "memory_store", memory_store_id: created.store.memoryStoreId, access: "read_only" },
      ]);
      expect(observed.metadata["alchemy::id"]).toBe("Report");

      const plan = yield* stack.plan(program(manual));
      expect(plan.resources.Report.action).toBe("noop");

      // Add a schedule and a budget, paused, in place.
      const scheduled = yield* stack.deploy(
        program({
          system: "You write reports.",
          deployment: {
            description: "Yearly report",
            schedule: { expression: "0 0 1 1 *", timezone: "UTC" },
            budget: { type: "limit", maxListCost: { currency: "USD", amount: "100" } },
            paused: true,
          },
        }),
      );
      expect(scheduled.deployment.deploymentId).toBe(created.deployment.deploymentId);
      expect(scheduled.deployment.status).toBe("paused");
      const paused = yield* deployments.getDeployment({
        deployment_id: created.deployment.deploymentId,
        anthropicBeta,
      });
      expect(paused.schedule).toMatchObject({ expression: "0 0 1 1 *", timezone: "UTC" });
      expect(paused.budget).toMatchObject({ max_list_cost: { currency: "USD", amount: "100" } });
      expect(paused.description).toBe("Yearly report");
      expect(paused.metadata.team).toBeUndefined();

      // A new agent version re-pins the deployment; dropping the schedule,
      // budget and pause clears them.
      const repinned = yield* stack.deploy(
        program({ system: "You write short reports.", deployment: {} }),
      );
      expect(repinned.agent.version).toBeGreaterThan(1);
      expect(repinned.deployment.agentVersion).toBe(repinned.agent.version);
      expect(repinned.deployment.status).toBe("active");
      const cleared = yield* deployments.getDeployment({
        deployment_id: created.deployment.deploymentId,
        anthropicBeta,
      });
      expect(cleared.schedule).toBeNull();
      expect(cleared.budget ?? null).toBeNull();
      expect(cleared.description).toBeNull();

      // Deployments cannot be deleted: destroy archives.
      yield* stack.destroy();
      const archived = yield* deployments.getDeployment({
        deployment_id: created.deployment.deploymentId,
        anthropicBeta,
      });
      expect(archived.archived_at).not.toBeNull();
    }),
  { tags: ["provider:anthropic", "provider:anthropic:deployment", "live"], timeout: 120_000 },
);
