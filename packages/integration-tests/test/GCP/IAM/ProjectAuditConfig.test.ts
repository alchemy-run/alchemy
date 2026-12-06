import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "creates, updates, and removes a project Data Access audit config without touching bindings",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.IAM.ProjectAuditConfig("SecretAudit", {
            service: "secretmanager.googleapis.com",
            auditLogConfigs: [{ logType: "ADMIN_READ" }, { logType: "DATA_READ" }],
          });
        }),
      );
      yield* expectFound(
        GCP.IAM.ProjectAuditConfig.lookup({ service: "secretmanager.googleapis.com" }),
        created,
      );

      expect(created.service).toEqual("secretmanager.googleapis.com");
      expect(created.auditLogConfigs).toEqual([
        { logType: "ADMIN_READ" },
        { logType: "DATA_READ" },
      ]);

      const plan = yield* stack.plan(
        Effect.gen(function* () {
          return yield* GCP.IAM.ProjectAuditConfig("SecretAudit", {
            service: "secretmanager.googleapis.com",
            auditLogConfigs: [{ logType: "DATA_READ" }, { logType: "ADMIN_READ" }],
          });
        }),
      );
      expect(plan.resources.SecretAudit?.action).toBe("noop");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GCP.IAM.ProjectAuditConfig("SecretAudit", {
            service: "secretmanager.googleapis.com",
            auditLogConfigs: [
              { logType: "ADMIN_READ" },
              { logType: "DATA_READ" },
              { logType: "DATA_WRITE" },
            ],
          });
        }),
      );
      expect(updated.auditLogConfigs).toEqual([
        { logType: "ADMIN_READ" },
        { logType: "DATA_READ" },
        { logType: "DATA_WRITE" },
      ]);

      yield* stack.destroy();

      const afterDestroy = yield* resourcemanager.getIamPolicyProjects({
        resource: `projects/${created.project}`,
        options: { requestedPolicyVersion: 3 },
      });
      expect(
        (afterDestroy.auditConfigs ?? []).find(
          (entry) => entry.service === "secretmanager.googleapis.com",
        ),
      ).toBeUndefined();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 120_000 },
);
