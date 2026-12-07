import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as resourcemanager from "@distilled.cloud/gcp/cloudresourcemanager_v3";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const service = "pubsub.googleapis.com";
const role = "roles/logging.viewer";

/**
 * The audit config, plus a project-level role grant deployed beside it:
 * both read-modify-write the same project IAM policy concurrently.
 */
const program = (logTypes: GCP.IAM.AuditLogType[]) =>
  Effect.gen(function* () {
    const config = yield* GCP.IAM.ProjectAuditConfig("PubSubAudit", {
      service,
      auditLogConfigs: logTypes.map((logType) => ({ logType })),
    });
    const account = yield* GCP.IAM.ServiceAccount("Auditor", { displayName: "Auditor" });
    const member = Output.interpolate`serviceAccount:${account.email}`;
    yield* GCP.IAM.Member("AuditorViewer", {
      kind: "project",
      name: config.project,
      role,
      member,
    });
    return { config, member };
  });

const projectPolicy = (project: string) =>
  resourcemanager.getIamPolicyProjects({
    resource: `projects/${project}`,
    options: { requestedPolicyVersion: 3 },
  });

/** Every audit config on the project except the one this suite manages. */
const otherAuditConfigs = (project: string) =>
  projectPolicy(project).pipe(
    Effect.map((policy) =>
      (policy.auditConfigs ?? [])
        .filter((entry) => entry.service !== service)
        .sort((left, right) => (left.service ?? "").localeCompare(right.service ?? "")),
    ),
  );

const hasGrant = (project: string, member: string) =>
  projectPolicy(project).pipe(
    Effect.map((policy) =>
      (policy.bindings ?? []).some(
        (binding) =>
          binding.role === role &&
          binding.condition === undefined &&
          (binding.members ?? []).includes(member),
      ),
    ),
  );

test.provider(
  "creates, updates, and removes a project Data Access audit config without touching bindings",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { project } = yield* GcpEnvironment.current;
      const othersBefore = yield* otherAuditConfigs(project);

      const created = yield* stack.deploy(program(["ADMIN_READ", "DATA_READ"]));
      yield* expectFound(GCP.IAM.ProjectAuditConfig.lookup({ service }), created.config);

      expect(created.config.service).toEqual(service);
      expect(created.config.auditLogConfigs).toEqual([
        { logType: "ADMIN_READ" },
        { logType: "DATA_READ" },
      ]);
      // The role grant written concurrently on the same policy survived.
      expect(yield* hasGrant(project, created.member)).toBe(true);
      // Audit configs for other services were left alone.
      expect(yield* otherAuditConfigs(project)).toEqual(othersBefore);

      // Log types are a set: a reordered list plans no change.
      const plan = yield* stack.plan(program(["DATA_READ", "ADMIN_READ"]));
      expect(plan.resources.PubSubAudit?.action).toBe("noop");

      const updated = yield* stack.deploy(program(["ADMIN_READ", "DATA_READ", "DATA_WRITE"]));
      expect(updated.config.auditLogConfigs).toEqual([
        { logType: "ADMIN_READ" },
        { logType: "DATA_READ" },
        { logType: "DATA_WRITE" },
      ]);
      const live = (yield* projectPolicy(project)).auditConfigs?.find(
        (entry) => entry.service === service,
      );
      expect(live?.auditLogConfigs?.map((item) => item.logType).sort()).toEqual([
        "ADMIN_READ",
        "DATA_READ",
        "DATA_WRITE",
      ]);
      expect(yield* hasGrant(project, created.member)).toBe(true);

      yield* stack.destroy();

      const afterDestroy = yield* projectPolicy(project).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (policy) =>
            (policy.auditConfigs ?? []).every((entry) => entry.service !== service),
          times: 10,
        }),
      );
      expect(
        (afterDestroy.auditConfigs ?? []).find((entry) => entry.service === service),
      ).toBeUndefined();
      expect(yield* otherAuditConfigs(project)).toEqual(othersBefore);
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 180_000 },
);

/** An audit config for `foreignService` that this stack did not write. */
const foreignService = "cloudkms.googleapis.com";

const setForeignConfig = (project: string) =>
  Effect.gen(function* () {
    const policy = yield* projectPolicy(project);
    const others = (policy.auditConfigs ?? []).filter((entry) => entry.service !== foreignService);
    yield* resourcemanager.setIamPolicyProjects({
      resource: `projects/${project}`,
      policy: {
        ...policy,
        auditConfigs: [
          ...others,
          { service: foreignService, auditLogConfigs: [{ logType: "DATA_READ" }] },
        ],
      },
      updateMask: "auditConfigs,etag",
    });
  }).pipe(
    // Other suites write this project's policy at the same time.
    Effect.retry({
      while: (error) => error._tag === "Conflict",
      times: 6,
      schedule: Schedule.exponential("1 second"),
    }),
  );

const foreign = (logTypes: GCP.IAM.AuditLogType[]) =>
  GCP.IAM.ProjectAuditConfig("KmsAudit", {
    service: foreignService,
    auditLogConfigs: logTypes.map((logType) => ({ logType })),
  });

test.provider(
  "refuses to take over an audit config it did not write unless adopted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { project } = yield* GcpEnvironment.current;
      yield* setForeignConfig(project);

      const refused = yield* stack.deploy(foreign(["ADMIN_READ"])).pipe(
        Effect.as(undefined),
        Effect.catchCause((cause) =>
          Effect.succeed(
            cause.reasons
              .map((reason) =>
                Cause.isFailReason(reason)
                  ? reason.error
                  : Cause.isDieReason(reason)
                    ? reason.defect
                    : undefined,
              )
              .find(
                (error): error is { _tag: "OwnedBySomeoneElse" } =>
                  typeof error === "object" &&
                  error !== null &&
                  "_tag" in error &&
                  error._tag === "OwnedBySomeoneElse",
              ),
          ),
        ),
      );
      expect(refused?._tag).toBe("OwnedBySomeoneElse");
      // The refused deploy left the foreign config as it was.
      const untouched = (yield* projectPolicy(project)).auditConfigs?.find(
        (entry) => entry.service === foreignService,
      );
      expect(untouched?.auditLogConfigs?.map((item) => item.logType)).toEqual(["DATA_READ"]);

      const adopted = yield* stack.deploy(foreign(["ADMIN_READ"]).pipe(adopt(true)));
      expect(adopted.auditLogConfigs).toEqual([{ logType: "ADMIN_READ" }]);

      yield* stack.destroy();

      const afterDestroy = yield* projectPolicy(project).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (policy) =>
            (policy.auditConfigs ?? []).every((entry) => entry.service !== foreignService),
          times: 10,
        }),
      );
      expect(
        (afterDestroy.auditConfigs ?? []).find((entry) => entry.service === foreignService),
      ).toBeUndefined();
    }).pipe(logLevel),
  { tags: ["provider:gcp", "provider:gcp:iam", "live"], timeout: 180_000 },
);
