import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as environments from "@distilled.cloud/anthropic/unstable/beta_environments";
import * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["managed-agents-2026-04-01"];

const environmentExists = (environmentId: string) =>
  environments.getEnvironment({ environment_id: environmentId, anthropicBeta }).pipe(
    Effect.map((environment) => environment.archived_at === null),
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
  );

test.provider(
  "create, update networking and packages, reset to defaults, and delete an environment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const limited = (props: Anthropic.EnvironmentProps) =>
        Effect.gen(function* () {
          return yield* Anthropic.Environment("Sandbox", props);
        });
      const locked: Anthropic.EnvironmentProps = {
        description: "locked down",
        networking: {
          type: "limited",
          allowedHosts: ["api.example.com"],
          allowPackageManagers: true,
        },
        packages: { pip: ["requests"] },
        metadata: { team: "agents" },
      };

      const created = yield* stack.deploy(limited(locked));
      expect(created.environmentId).toMatch(/^env_/);
      expect(created.type).toBe("cloud");
      const observed = yield* environments.getEnvironment({
        environment_id: created.environmentId,
        anthropicBeta,
      });
      expect(observed.description).toBe("locked down");
      expect(observed.metadata["alchemy::id"]).toBe("Sandbox");
      expect(observed.config).toMatchObject({
        type: "cloud",
        networking: {
          type: "limited",
          allowed_hosts: ["api.example.com"],
          allow_package_managers: true,
          allow_mcp_servers: false,
        },
        packages: { pip: ["requests"], npm: [] },
      });

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(limited(locked));
      expect(plan.resources.Sandbox.action).toBe("noop");

      // Dropping the props resets every default in place: the API keeps
      // omitted fields, so the provider spells the defaults out.
      const opened = yield* stack.deploy(limited({ metadata: { team: "infra" } }));
      expect(opened.environmentId).toBe(created.environmentId);
      const reset = yield* environments.getEnvironment({
        environment_id: created.environmentId,
        anthropicBeta,
      });
      expect(reset.description).toBeNull();
      expect(reset.metadata.team).toBe("infra");
      expect(reset.config).toMatchObject({
        type: "cloud",
        networking: { type: "unrestricted" },
        packages: { pip: [] },
      });

      // The environment's kind is fixed at creation: a new one replaces it.
      const replaced = yield* stack.deploy(limited({ type: "self_hosted" }));
      expect(replaced.environmentId).not.toBe(created.environmentId);
      expect(replaced.type).toBe("self_hosted");
      expect(yield* environmentExists(created.environmentId)).toBe(false);

      yield* stack.destroy();
      expect(yield* environmentExists(replaced.environmentId)).toBe(false);
    }),
  { tags: ["provider:anthropic", "provider:anthropic:environment", "live"], timeout: 120_000 },
);

test.provider(
  "deletes a self-hosted environment whose work queue holds a session",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const agent = yield* Anthropic.Agent("Queued", { model: "claude-haiku-4-5" });
          const fleet = yield* Anthropic.Environment("Fleet", { type: "self_hosted" });
          return { agentId: agent.agentId, environmentId: fleet.environmentId };
        }),
      );
      // No worker polls this environment, so the session's work stays queued.
      const session = yield* sessions.createSession({
        agent: deployed.agentId,
        environment_id: deployed.environmentId,
        initial_events: [{ type: "user.message", content: [{ type: "text", text: "Say pong." }] }],
        anthropicBeta,
      });
      const stats = yield* environments
        .getEnvironmentStats({ environment_id: deployed.environmentId, anthropicBeta })
        .pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (queue) => queue.depth > 0,
            times: 10,
          }),
        );
      expect(stats.depth).toBe(1);
      // The API refuses to delete it as it is.
      const refused = yield* environments
        .deleteEnvironment({ environment_id: deployed.environmentId, anthropicBeta })
        .pipe(
          Effect.as("deleted"),
          Effect.catchTag("WorkQueueNotEmpty", (error) => Effect.succeed(error._tag)),
        );
      expect(refused).toBe("WorkQueueNotEmpty");

      yield* stack.destroy();
      expect(yield* environmentExists(deployed.environmentId)).toBe(false);
      yield* sessions
        .deleteSession({ session_id: session.id, anthropicBeta })
        .pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
  { tags: ["provider:anthropic", "provider:anthropic:environment", "live"], timeout: 120_000 },
);
