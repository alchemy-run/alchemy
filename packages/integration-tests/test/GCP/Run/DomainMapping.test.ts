import * as GCP from "@alchemy.run/gcp";
import { GcpEnvironment } from "@alchemy.run/gcp/Environment";
import { alchemyLabelKeys } from "@alchemy.run/gcp/Labels";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as run from "@distilled.cloud/gcp/run_v1";
import * as Effect from "effect/Effect";
import { missingName } from "../../lookup.ts";
import { expectFound } from "../lookup.ts";

const { test } = Test.make({ providers: GCP.providers() });

test.provider(
  "list labelled Cloud Run domain mappings across locations without a verified hostname",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { project } = yield* GcpEnvironment.current;
      const page = yield* run.listProjectsLocationsDomainmappings({
        parent: `projects/${project}/locations/-`,
        labelSelector: alchemyLabelKeys.stack,
        limit: 10,
      });
      expect(page.kind).toBe("DomainMappingList");
      for (const item of page.items ?? []) {
        expect(item.metadata?.labels?.[alchemyLabelKeys.stack]).toBeTruthy();
        expect(item.metadata?.labels?.["cloud.googleapis.com/location"]).toBeTruthy();
      }
      yield* stack.destroy();
    }),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 90_000 },
);

// An unused hostname beneath a verified domain. This test never publishes DNS.
const domain = process.env.GCP_TEST_RUN_DOMAIN;
test.provider.skipIf(!domain)(
  "replace a service behind a verified hostname before certificate issuance",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const id = missingName(stack.stage, "mapping");
      const program = (serviceId: string, location = "us-central1") =>
        Effect.gen(function* () {
          const service = yield* GCP.Run.Service("Api", {
            serviceId,
            location,
            template: { containers: [{ image: "us-docker.pkg.dev/cloudrun/container/hello" }] },
          });
          return yield* GCP.Run.DomainMapping("Domain", {
            domain: domain!,
            location: service.location,
            routeName: service.serviceId,
          });
        });
      const created = yield* stack.deploy(program(id));
      expect(created.records.length).toBeGreaterThan(0);
      const unchanged = yield* stack.deploy(program(id));
      expect(unchanged.uid).toEqual(created.uid);
      yield* expectFound(
        GCP.Run.DomainMapping.lookup({ domain: created.domain, location: created.location }),
        created,
        { ignore: ["ready"] },
      );
      const next = id + "-next";
      let previous = created;
      for (const candidate of [program(next), program(next, "europe-west1")]) {
        const plan = yield* stack.plan(candidate);
        expect(plan.resources.Domain).toMatchObject({ action: "replace", deleteFirst: true });
        const replaced = yield* stack.deploy(candidate);
        expect(replaced.uid).not.toEqual(previous.uid);
        const observed = yield* run.getProjectsLocationsDomainmappings({ name: replaced.name });
        expect(observed.spec?.routeName).toBe(next);
        previous = replaced;
      }
      expect(previous.location).toBe("europe-west1");
      const oldRegion = yield* Effect.flip(
        run.getProjectsLocationsDomainmappings({ name: created.name }),
      );
      expect(oldRegion._tag).toEqual("NotFound");
      yield* stack.destroy();
      const missing = yield* Effect.flip(
        run.getProjectsLocationsDomainmappings({ name: previous.name }),
      );
      expect(missing._tag).toEqual("NotFound");
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie))),
  { tags: ["provider:gcp", "provider:gcp:run", "live"], timeout: 600_000 },
);
