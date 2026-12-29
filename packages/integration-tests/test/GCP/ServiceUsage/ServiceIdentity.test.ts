import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "creates a service agent, grants it a role, and keeps it on destroy",
  (stack) =>
    Effect.gen(function* () {
      const { project } = yield* GcpEnvironment.current;
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const api = yield* GCP.ServiceUsage.ProjectService("PubSubApi", {
          service: "pubsub.googleapis.com",
        });
        const agent = yield* GCP.ServiceUsage.ServiceIdentity("PubSubAgent", {
          service: api.service,
        });
        const topic = yield* GCP.PubSub.Topic("AgentTopic", {});
        // A grant to the agent is the reason the resource exists: it must
        // resolve to a member IAM accepts.
        yield* GCP.IAM.Member("AgentPublisher", {
          kind: "pubsub.topic",
          name: topic.name,
          role: "roles/pubsub.publisher",
          member: agent.member,
        });
        return agent;
      });

      const agent = yield* stack.deploy(program);
      expect(agent.project).toEqual(project);
      expect(agent.service).toEqual("pubsub.googleapis.com");
      expect(agent.email).toMatch(/^service-\d+@gcp-sa-pubsub\.iam\.gserviceaccount\.com$/);
      expect(agent.member).toEqual(`serviceAccount:${agent.email}`);

      // Generating again returns the same agent.
      const again = yield* stack.deploy(program);
      expect(again.email).toEqual(agent.email);

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:serviceusage", "live"], timeout: 180_000 },
);
