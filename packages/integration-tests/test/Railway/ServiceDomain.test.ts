import * as Railway from "@alchemy.run/railway";
import { listServiceDomains } from "@alchemy.run/railway/ServiceDomain";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { testName } from "../names.ts";
import { railwayApi } from "./limit.ts";
import { fileProject } from "./suiteProject.ts";

const railwayProviders = Railway.providers();
const { test } = Test.make({ limit: railwayApi, providers: railwayProviders });
const { sharedPartition } = fileProject(railwayProviders, "RailwayServiceDomainProject");

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

/** The Service, and a second generated domain on it when `domain` is given. */
const program = (domain?: { targetPort: number; subdomain: string }) =>
  Effect.gen(function* () {
    const { project, environment } = yield* sharedPartition;
    const api = yield* Railway.Service("DomainApi", {
      project,
      environment,
      image: "hashicorp/http-echo",
      port: 5678,
      healthcheckPath: "/health",
    });
    const extra =
      domain === undefined
        ? undefined
        : yield* Railway.ServiceDomain("Extra", { service: api, ...domain });
    return { api, extra };
  });

test.provider(
  "a second generated domain is created, retargeted in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // A label of the test's own: it is global across Railway.
      const subdomain = testName("alchemy-extra-domain");

      const created = yield* stack.deploy(program({ targetPort: 5678, subdomain }));
      const extra = created.extra!;
      expect(extra.url).toEqual(`https://${subdomain}.up.railway.app`);
      expect(extra.targetPort).toEqual(5678);
      // Beside the Service's own domain, not in place of it.
      expect(extra.domainId).not.toEqual(created.api.domainId);

      const live = () =>
        listServiceDomains(created.api.projectId, created.api.environmentId, created.api.serviceId);
      const listed = yield* live();
      expect(listed.map((row) => row.id)).toContain(created.api.domainId);
      expect(listed.find((row) => row.id === extra.domainId)?.domain).toEqual(
        `${subdomain}.up.railway.app`,
      );

      // The new domain reaches the Service's port.
      const status = yield* HttpClient.get(extra.url).pipe(
        Effect.map((response) => response.status),
        Effect.repeat({
          schedule: Schedule.spaced("5 seconds"),
          until: (code) => code === 200,
          times: 18,
        }),
      );
      expect(status).toEqual(200);

      // The port changes in place: the same domain, the same name.
      const retargeted = yield* stack.deploy(program({ targetPort: 9000, subdomain }));
      expect(retargeted.extra!.domainId).toEqual(extra.domainId);
      expect(retargeted.extra!.url).toEqual(extra.url);
      expect((yield* live()).find((row) => row.id === extra.domainId)?.targetPort).toEqual(9000);

      // Unchanged props plan nothing.
      const plan = yield* stack.plan(program({ targetPort: 9000, subdomain }));
      expect(plan.resources.Extra?.action).toEqual("noop");

      // Removing it leaves the Service's own domain.
      const removed = yield* stack.deploy(program());
      const remaining = yield* live().pipe(
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (rows) => !rows.some((row) => row.id === extra.domainId),
          times: 10,
        }),
      );
      expect(remaining.map((row) => row.id)).not.toContain(extra.domainId);
      expect(remaining.map((row) => row.id)).toContain(removed.api.domainId);

      yield* stack.destroy();
    }).pipe(logLevel),
  { timeout: 600_000, tags: ["provider:railway", "live"] },
);
