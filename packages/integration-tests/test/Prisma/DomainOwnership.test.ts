import * as Prisma from "@alchemy.run/prisma";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { getProject } from "@distilled.cloud/prisma/management";
import {
  createWorkspaceDomainOwnership,
  deleteDomainOwnership,
  getWorkspaceDomainOwnerships,
} from "@distilled.cloud/prisma/unstable/management";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import { LookupNotFoundError } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { failureOf } from "./fixtures/Live.ts";

const { test } = Test.make({ providers: Prisma.providers() });

const tags = [
  "live",
  "provider:prisma",
  "provider:prisma:domainownership",
  "provider:prisma:project",
];

/** A domain under `example.com` that is unique to this test and stage. */
const domainFor = (stack: Test.ScratchStack, label: string) =>
  `${label}-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.example.com`;

const project = Prisma.Project("Project", { createDatabase: false });

const workspaceOf = (projectId: string) =>
  getProject({ id: projectId }).pipe(Effect.map(({ data }) => data.workspace.id));

const ownershipsOf = (workspaceId: string, domain: string) =>
  getWorkspaceDomainOwnerships({ workspaceId, domain }).pipe(
    Effect.map(({ data }) => data.filter((row) => row.domain === domain)),
  );

/** A domain ownership made outside the stack, deleted when the test's scope closes. */
const madeElsewhere = (workspaceId: string, domain: string) =>
  Effect.acquireRelease(
    createWorkspaceDomainOwnership({ workspaceId, domain }).pipe(Effect.map(({ data }) => data)),
    (row) =>
      deleteDomainOwnership({ domainOwnershipId: row.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
        Effect.orDie,
      ),
  );

test.provider(
  "saves a domain ownership unverified with the record to publish while the TXT record is absent, and destroy deletes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainFor(stack, "do-absent");
      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const owner = yield* project;
          const ownership = yield* Prisma.DomainOwnership("Ownership", { project: owner, domain });
          return { project: owner, ownership };
        }),
      );
      const workspaceId = yield* workspaceOf(deployed.project.projectId);

      expect(deployed.ownership.status).toBe("unverified");
      expect(deployed.ownership.recordName).toBe(`_prisma-verification.${domain}`);
      expect(deployed.ownership.recordValue).toMatch(/^prisma-verification=[0-9a-f]{64}$/);
      expect((yield* ownershipsOf(workspaceId, domain)).map((row) => row.id)).toEqual([
        deployed.ownership.domainOwnershipId,
      ]);

      yield* stack.destroy();
      expect(yield* ownershipsOf(workspaceId, domain)).toEqual([]);
    }),
  { tags, timeout: 300_000 },
);

test.provider(
  "refuses a domain ownership made outside the stack without --adopt, takes it over with adopt(true), and destroy deletes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainFor(stack, "do-adopt");
      const { projectId } = yield* stack.deploy(project);
      const workspaceId = yield* workspaceOf(projectId);
      const existing = yield* madeElsewhere(workspaceId, domain);
      const declare = Effect.gen(function* () {
        const owner = yield* project;
        return yield* Prisma.DomainOwnership("Ownership", { project: owner, domain });
      });

      const refused = yield* failureOf(stack.deploy(declare));
      expect(refused.errors.some((error) => error instanceof OwnedBySomeoneElse)).toBe(true);
      expect((yield* ownershipsOf(workspaceId, domain)).map((row) => row.id)).toEqual([
        existing.id,
      ]);

      const adopted = yield* stack.deploy(declare.pipe(adopt(true)));
      expect(adopted.domainOwnershipId).toBe(existing.id);
      expect(adopted.recordName).toBe(existing.verification.name);

      yield* stack.destroy();
      expect(yield* ownershipsOf(workspaceId, domain)).toEqual([]);
    }).pipe(Effect.scoped),
  { tags, timeout: 300_000 },
);

test.provider(
  "lookup reads a domain ownership the stack does not manage, and destroy leaves it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainFor(stack, "do-lookup");
      const { projectId } = yield* stack.deploy(project);
      const workspaceId = yield* workspaceOf(projectId);
      const existing = yield* madeElsewhere(workspaceId, domain);

      const found = yield* stack.deploy(
        Effect.gen(function* () {
          const owner = yield* project;
          const ownership = Prisma.DomainOwnership.lookup({ project: owner, domain });
          return {
            domainOwnershipId: ownership.domainOwnershipId,
            status: ownership.status,
            recordName: ownership.recordName,
          };
        }),
      );
      expect(found).toEqual({
        domainOwnershipId: existing.id,
        status: "unverified",
        recordName: existing.verification.name,
      });

      yield* stack.destroy();
      expect((yield* ownershipsOf(workspaceId, domain)).map((row) => row.id)).toEqual([
        existing.id,
      ]);
    }).pipe(Effect.scoped),
  { tags, timeout: 300_000 },
);

test.provider(
  "lookup fails the deploy when the workspace has no domain ownership for the domain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = domainFor(stack, "do-missing");
      const missing = yield* failureOf(
        stack.deploy(
          Effect.gen(function* () {
            const owner = yield* project;
            return Prisma.DomainOwnership.lookup({ project: owner, domain }).domainOwnershipId;
          }),
        ),
      );
      expect(missing.errors.some((error) => error instanceof LookupNotFoundError)).toBe(true);
      yield* stack.destroy();
    }),
  { tags, timeout: 300_000 },
);
