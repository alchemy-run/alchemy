import * as Railway from "@alchemy.run/railway";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { railwayApi } from "./limit.ts";
import { filePartition } from "./suiteProject.ts";

const railwayProviders = Railway.providers();
const { test } = Test.make({ limit: railwayApi, providers: railwayProviders });
const { sharedPartition } = filePartition(railwayProviders, "RailwayAuditLogPartition");

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "list workspace audit logs",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const types = yield* Railway.listAuditLogEventTypes();
      expect(Array.isArray(types)).toEqual(true);
      for (const item of types) {
        expect(item.eventType).toEqual(expect.any(String));
        expect(item.eventType.length).toBeGreaterThan(0);
        expect(item.description).toEqual(expect.any(String));
      }

      const logs = yield* Railway.listAuditLogs({ first: 10 });
      expect(Array.isArray(logs)).toEqual(true);
      for (const log of logs) {
        expect(log.id).toEqual(expect.any(String));
        expect(log.id.length).toBeGreaterThan(0);
        expect(log.eventType).toEqual(expect.any(String));
        expect(log.eventType.length).toBeGreaterThan(0);
        expect(log.createdAt).toEqual(expect.any(String));
      }

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const { project, environment } = yield* sharedPartition;
          return { project, environment };
        }),
      );

      const projectLogs = yield* Railway.listAuditLogs({
        project: created.project,
        environment: created.environment,
        first: 10,
      });
      expect(Array.isArray(projectLogs)).toEqual(true);
      expect(
        projectLogs.every(
          (log) => log.projectId === undefined || log.projectId === created.project.projectId,
        ),
      ).toEqual(true);

      const first = logs[0] ?? projectLogs[0];
      if (first !== undefined) {
        const fetched = yield* Railway.getAuditLog({ id: first.id });
        expect(fetched.id).toEqual(first.id);
        expect(fetched.eventType).toEqual(first.eventType);
      }

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "live",
    ],
    timeout: 120_000,
  },
);
