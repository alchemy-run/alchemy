import * as Railway from "@alchemy.run/railway";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Query } from "@distilled.cloud/core/query";
import { Railway as RailwaySdk } from "@distilled.cloud/railway";
import type { Output } from "alchemy/Output";
import { ref } from "alchemy/Ref";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { railwayApi } from "./limit.ts";
import { suitePartition } from "./suiteProject.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

type Assert<T extends true> = T;
type _RejectUnnamedResource = Assert<
  Railway.TcpProxy extends Railway.VariableRefSource ? false : true
>;

const reference = (source: Railway.VariableRefSource, key: string | Output<string>) =>
  Railway.ref(source, key);
type _WidenedSource = Assert<Output<string> extends ReturnType<typeof reference> ? true : false>;

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const asVariableMap = (variables: unknown): Record<string, string> => {
  // distilled marks the variables map sensitive, so it arrives as Redacted.
  const value = reveal(variables);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      out[key] = item;
    }
  }
  return out;
};

const queryVariables = Query.fn(
  (projectId: string, environmentId: string, serviceId?: string, unrendered: boolean = true) =>
    RailwaySdk.variables({
      projectId,
      environmentId,
      ...(serviceId !== undefined ? { serviceId } : {}),
      unrendered,
    }),
);

const readVariables = (projectId: string, environmentId: string, serviceId?: string) =>
  queryVariables(projectId, environmentId, serviceId).pipe(
    Effect.map(asVariableMap),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed<Record<string, string>>({})),
  );

const waitUntilVariableGone = (
  projectId: string,
  environmentId: string,
  name: string,
  serviceId?: string,
) =>
  readVariables(projectId, environmentId, serviceId).pipe(
    Effect.map((vars) => (Object.hasOwn(vars, name) ? ("found" as const) : ("gone" as const))),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

const isPostgresUri = (value: string | undefined) =>
  value !== undefined && (value.startsWith("postgres://") || value.startsWith("postgresql://"));

test.provider(
  "variable references use the physical service name and the shared variable's key",
  (stack) =>
    Effect.gen(function* () {
      const literal: string = Railway.ref({ LogicalId: "Db" }, "DATABASE_URL");
      expect(literal).toEqual("${{Db.DATABASE_URL}}");
      expect(Railway.ref("shared", "SENTRY_DSN")).toEqual("${{shared.SENTRY_DSN}}");

      yield* stack.destroy();

      const name = `Primary Database ${stack.stage}`;
      const program = Effect.gen(function* () {
        const { project, environment } = yield* suitePartition;
        const db = yield* Railway.Postgres("Db", { project, environment, name, public: false });
        const template: Output<string> = Railway.ref(db, "DATABASE_URL");
        const sentry = yield* Railway.Variable("SentryDsn", {
          project,
          environment,
          name: "SENTRY_DSN",
          value: "https://example.ingest.sentry.io/1",
        });
        const sentryRef = yield* Railway.Variable("SentryDsnRef", {
          project,
          environment,
          service: db,
          name: "SENTRY_DSN",
          value: Railway.ref(sentry),
        });
        const dynamic = Railway.ref(ref<Railway.Postgres>("Db"), sentryRef.name);
        const api = yield* Railway.Service("Api", {
          project,
          environment,
          image: "nginx:alpine",
          publicDomain: false,
          env: { FROM_SERVICE: dynamic },
        });
        const databaseUrl = yield* Railway.Variable("DatabaseUrl", {
          project,
          environment,
          service: api,
          name: "DATABASE_URL",
          value: template,
        });
        const fromDb = Railway.ref(yield* Railway.Postgres.ref("Db"), "DATABASE_URL");
        const fromShared = Railway.ref(yield* Railway.Variable.ref("SentryDsn"));
        return { api, db, databaseUrl, sentry, template, dynamic, fromDb, fromShared };
      });
      const created = yield* stack.deploy(program);

      expect(created.db.name).toEqual(name);
      expect(created.template).toEqual(`\${{"${name}".DATABASE_URL}}`);
      expect(created.fromDb).toEqual(created.template);
      expect(created.fromShared).toEqual("${{shared.SENTRY_DSN}}");
      expect(created.dynamic).toEqual(`\${{"${name}".SENTRY_DSN}}`);

      expect(created.databaseUrl.name).toEqual("DATABASE_URL");
      expect(created.databaseUrl.serviceId).toEqual(created.api.serviceId);
      expect(Object.hasOwn(created.databaseUrl, "value")).toBe(false);

      const shared = yield* readVariables(
        created.databaseUrl.projectId,
        created.databaseUrl.environmentId,
      );
      expect(shared.SENTRY_DSN).toEqual("https://example.ingest.sentry.io/1");
      const rendered = yield* queryVariables(
        created.databaseUrl.projectId,
        created.databaseUrl.environmentId,
        created.api.serviceId,
        false,
      ).pipe(Effect.map(asVariableMap));
      expect(rendered.FROM_SERVICE).toEqual(shared.SENTRY_DSN);
      expect(isPostgresUri(rendered.DATABASE_URL)).toBe(true);

      const onApi = yield* readVariables(
        created.api.projectId,
        created.api.environmentId,
        created.api.serviceId,
      );
      expect(onApi.DATABASE_URL).toEqual(created.template);
      expect(onApi.DATABASE_URL).not.toEqual(Redacted.value(created.db.connectionUri));
      expect(onApi.FROM_SERVICE).toEqual(created.dynamic);
      const onDb = yield* readVariables(
        created.db.projectId,
        created.db.environmentId,
        created.db.serviceId,
      );
      expect(onDb.SENTRY_DSN).toEqual("${{shared.SENTRY_DSN}}");
      expect(onDb.DATABASE_URL).not.toEqual(created.template);
      expect((onDb.DATABASE_URL ?? "").includes("${{")).toBe(true);

      const redeployed = yield* stack.deploy(program);
      expect(redeployed.db.serviceId).toEqual(created.db.serviceId);
      expect(redeployed.template).toEqual(created.template);

      yield* stack.destroy();

      const variableGone = yield* waitUntilVariableGone(
        created.sentry.projectId,
        created.sentry.environmentId,
        created.sentry.name,
      );
      expect(variableGone).toEqual("gone");
    }).pipe(logLevel),
  {
    tags: [
      "provider:railway",
      "provider:railway:postgres",
      "provider:railway:project",
      "provider:railway:projectenvironment",
      "provider:railway:service",
      "provider:railway:variable",
      "live",
    ],
    timeout: 120_000,
  },
);
