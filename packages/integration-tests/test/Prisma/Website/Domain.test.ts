import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import * as Prisma from "@alchemy.run/prisma";
import { CustomDomain } from "@alchemy.run/prisma/CustomDomain";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as dns from "@distilled.cloud/cloudflare/dns";
import { getProject } from "@distilled.cloud/prisma/management";
import {
  getDomain,
  getDomainOwnership,
  getService,
  getServiceUrls,
  getUrl,
  getWorkspaceDomainOwnerships,
} from "@distilled.cloud/prisma/unstable/management";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as DNS from "alchemy/DNS/Adapter";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
// The upgrade test reads the ownership TXT that a custom domain needed before this release.
import { DomainOwnershipRecord } from "../../../../prisma/src/internal/DomainOwnershipRecord.ts";
import { cloneFixture } from "../../Cloudflare/Utils/Fixture.ts";
import {
  checkOnceThenPollUntilActive,
  pollUntilActive,
  expectGone,
  expectProjectGone,
  failureOf,
  switchboardOf,
  waitForAuthoritativeRecords,
} from "../fixtures/Live.ts";

const MARKER = "StaticSite fixture v1";

/** Copies the static site fixture into a temporary directory and returns its path. */
const siteFixture = (prefix: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return yield* cloneFixture(
      path.resolve(import.meta.dirname, "../../Cloudflare/Website/staticsite-fixture"),
      {
        prefix,
        tempRoot: path.resolve(import.meta.dirname, "../../../.tmp"),
        entries: ["src", "build.sh"],
      },
    );
  });

const live = Test.make({ providers: Prisma.providers() });

live.test.provider(
  "a site with a domain and no dns saves a pending RoutingUrl and an unverified domain ownership, and destroy deletes both",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = `site-plain-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.example.com`;
      const cwd = yield* siteFixture("alchemy-prisma-plain-domain-");

      const site = yield* stack.deploy(
        Prisma.Website.StaticSite("Site", {
          cwd,
          command: "bash build.sh",
          shell: true,
          outdir: "dist",
          domain: hostname,
        }),
      );
      const domain = site.domain!;
      const ownership = site.domainOwnership!;
      const projectId = typeof site.project === "string" ? site.project : site.project!.projectId;
      expect(domain.hostname).toBe(hostname);
      expect(domain.serviceId).toBe(site.compute!.appId);
      expect(domain.status).toBe("pending");
      expect(domain.records.find((record) => record.type === "CNAME")?.value).toBe(
        switchboardOf(site.compute!.appEndpointDomain),
      );
      expect(ownership.domain).toBe(hostname);
      expect(ownership.status).toBe("unverified");
      const recorded = yield* getDomainOwnership({
        domainOwnershipId: ownership.domainOwnershipId,
      });
      expect(recorded.data.domain).toBe(hostname);

      const workspaceId = (yield* getProject({ id: projectId })).data.workspace.id;
      yield* stack.destroy();
      yield* expectGone(
        getUrl({ id: domain.routingUrlId }).pipe(
          Effect.as(false),
          Effect.catchTag("NotFound", () => Effect.succeed(true)),
        ),
      );
      const left = (yield* getWorkspaceDomainOwnerships({ workspaceId, domain: hostname })).data;
      expect(left.filter((row) => row.domain === hostname)).toEqual([]);
      yield* expectProjectGone(projectId);
    }),
  {
    tags: [
      "live",
      "provider:prisma",
      "provider:prisma:routingurl",
      "provider:prisma:domainownership",
      "provider:prisma:website",
    ],
    timeout: 600_000,
  },
);

const { test } = Test.make({
  providers: Layer.mergeAll(Prisma.providers(), Cloudflare.providers()),
});

const ZONE = "alchemy-test-2.us";

class SiteNotServing extends Data.TaggedError("SiteNotServing")<{
  readonly status: number;
}> {}

const trimDot = (value: string) => value.replace(/\.$/, "").toLowerCase();

const resolveZoneId = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  const zone = yield* findZoneByName({ accountId, name: ZONE });
  if (!zone) {
    return yield* Effect.die(new Error(`zone "${ZONE}" not found`));
  }
  return zone.id;
});

/** Every Cloudflare record at or below `hostname`. */
const recordsUnder = (zoneId: string, hostname: string) =>
  dns.listRecords.items({ zoneId, name: { endswith: hostname } }).pipe(
    Stream.runCollect,
    Effect.map((chunk) =>
      Array.from(chunk).filter(
        (record) =>
          trimDot(record.name) === hostname || trimDot(record.name).endsWith(`.${hostname}`),
      ),
    ),
  );

const routingUrlGone = (id: string) =>
  getUrl({ id }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
  );

test.provider.skipIf(process.env.ALCHEMY_RUN_LIVE_PRISMA_TESTS !== "true")(
  "Cloudflare DNS publishes a site's TXT and CNAME; the hostname activates and serves HTTPS",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const HOSTNAME = `prisma-dns-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ZONE}`;
      const zoneId = yield* resolveZoneId;
      const cwd = yield* siteFixture("alchemy-prisma-dns-");

      const site = yield* stack.deploy(
        Prisma.Website.StaticSite("Site", {
          cwd,
          command: "bash build.sh",
          shell: true,
          outdir: "dist",
          domain: { name: HOSTNAME, dns: Cloudflare.DNS.Adapter() },
        }),
      );
      expect(site.url).toBe(`https://${HOSTNAME}`);
      const domain = site.domain!;
      const projectId = typeof site.project === "string" ? site.project : site.project!.projectId;
      expect(domain.hostname).toBe(HOSTNAME);
      expect(domain.serviceId).toBe(site.compute!.appId);

      const switchboard = switchboardOf(site.compute!.appEndpointDomain);
      const all = yield* recordsUnder(zoneId, HOSTNAME);
      expect(
        all
          .map((record) => ({
            name: trimDot(record.name),
            type: record.type,
            value:
              record.type === "TXT"
                ? (record.content ?? "").replaceAll('"', "")
                : trimDot(record.content ?? ""),
          }))
          .sort((a, b) => a.type.localeCompare(b.type)),
      ).toEqual([
        { name: HOSTNAME, type: "CNAME", value: switchboard },
        {
          name: `_prisma-verification.${HOSTNAME}`,
          type: "TXT",
          value: expect.stringMatching(/^prisma-verification=[0-9a-f]{64}$/),
        },
      ]);
      expect(all.every((record) => record.proxied !== true)).toBe(true);

      // The deploy publishes the records and returns; Prisma then issues the certificate.
      expect((yield* pollUntilActive(domain.routingUrlId)).status).toBe("active");
      expect(site.domainOwnership!.domain).toBe(HOSTNAME);

      const client = yield* HttpClient.HttpClient;
      const body = yield* client.get(`https://${HOSTNAME}/`).pipe(
        Effect.flatMap(
          (res): Effect.Effect<string, HttpClientError.HttpClientError | SiteNotServing> =>
            res.status === 200 ? res.text : Effect.fail(new SiteNotServing({ status: res.status })),
        ),
        Effect.timeout("10 seconds"),
        Effect.retry({ schedule: Schedule.spaced("10 seconds"), times: 30 }),
      );
      expect(body).toContain(MARKER);

      // Read before destroy deletes the project the lookup goes through.
      const workspaceId = (yield* getProject({ id: projectId })).data.workspace.id;
      yield* stack.destroy();

      expect(yield* recordsUnder(zoneId, HOSTNAME)).toEqual([]);
      expect(yield* routingUrlGone(domain.routingUrlId)).toBe("gone");
      // The site declared this domain ownership, so destroy deletes it.
      const ownerships = (yield* getWorkspaceDomainOwnerships({ workspaceId, domain: HOSTNAME }))
        .data;
      expect(ownerships.filter((ownership) => ownership.domain === HOSTNAME)).toEqual([]);
      expect(
        yield* getProject({ id: projectId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        ),
      ).toBe("gone");
    }),
  {
    tags: [
      "provider:prisma",
      "provider:prisma:routingurl",
      "provider:prisma:website",
      "provider:cloudflare",
      "provider:cloudflare:dns",
      "live",
    ],
    timeout: 900_000,
  },
);

test.provider.skipIf(process.env.ALCHEMY_RUN_LIVE_PRISMA_TESTS !== "true")(
  "a site with a plain domain on a non-default Branch deploys pending and serves once its records are published",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* resolveZoneId;
      const hostname = `prisma-preview-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ZONE}`;
      const cwd = yield* siteFixture("alchemy-prisma-preview-dns-");

      const branchStack = Effect.gen(function* () {
        const project = yield* Prisma.Project("Project", { createDatabase: false });
        const branch = yield* Prisma.Branch("Preview", { project, gitName: "preview" });
        return { project, branch };
      });
      // The Branch exists before the site resolves it by git name.
      yield* stack.deploy(branchStack);

      const siteStack = (records: ReadonlyArray<{ type: string; name: string; value: string }>) =>
        Effect.gen(function* () {
          const { project, branch } = yield* branchStack;
          const site = yield* Prisma.Website.StaticSite("Site", {
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
            project,
            branchGitName: "preview",
            domain: hostname,
          });
          for (const record of records) {
            yield* Cloudflare.DNS.Record(`Domain${record.type}`, {
              zoneId,
              name: record.name,
              type: record.type === "TXT" ? "TXT" : "CNAME",
              content: record.value,
              ...(record.type === "TXT" ? {} : { proxied: false }),
            });
          }
          return { project, branch, site };
        });

      // DNS is not ready: the deploy still succeeds and names the records.
      const pending = yield* stack.deploy(siteStack([]));
      const domain = pending.site.domain!;
      expect(domain.status).toBe("pending");
      expect(domain.records.map((record) => record.type).sort()).toEqual(["CNAME", "TXT"]);
      expect(pending.branch.isDefault).toBe(false);
      const app = yield* getService({ serviceId: pending.site.compute!.appId });
      expect(app.data.branchId).toBe(pending.branch.branchId);

      yield* stack.deploy(siteStack(domain.records));
      // Prisma verifies the TXT only when asked, so both records must be visible first.
      yield* waitForAuthoritativeRecords(ZONE, domain.records);
      expect((yield* checkOnceThenPollUntilActive(domain.routingUrlId)).status).toBe("active");

      yield* stack.destroy();

      expect(yield* routingUrlGone(domain.routingUrlId)).toBe("gone");
      expect(
        yield* getProject({ id: pending.project.projectId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        ),
      ).toBe("gone");
      expect(yield* recordsUnder(zoneId, hostname)).toEqual([]);
    }),
  {
    tags: [
      "provider:prisma",
      "provider:prisma:routingurl",
      "provider:prisma:branch",
      "provider:prisma:website",
      "provider:cloudflare",
      "provider:cloudflare:dns",
      "live",
    ],
    timeout: 900_000,
  },
);

test.provider.skipIf(process.env.ALCHEMY_RUN_LIVE_PRISMA_TESTS !== "true")(
  "a site deployed with the released domain wiring keeps one row and its records through the upgrade",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* resolveZoneId;
      const hostname = `prisma-upgrade-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ZONE}`;
      const cwd = yield* siteFixture("alchemy-prisma-upgrade-");
      const siteProps = { cwd, command: "bash build.sh", shell: true, outdir: "dist" };
      // Prisma has required the ownership TXT for a new custom domain since
      // 2026-10-24; it stays declared in both deploys, outside the site.
      const ownershipTxt = (site: Prisma.Website.Website) =>
        Effect.gen(function* () {
          const verification = yield* DomainOwnershipRecord("Verification", {
            project: site.project as Prisma.Project,
            domain: hostname,
          });
          return yield* Cloudflare.DNS.Record("OwnershipTxt", {
            zoneId,
            name: verification.recordName,
            type: "TXT",
            content: verification.recordValue,
          });
        });

      // What the released Alchemy declared for `domain: { name, dns }`.
      const released = yield* stack.deploy(
        Effect.gen(function* () {
          const site = yield* Prisma.Website.StaticSite("Site", siteProps);
          const txt = yield* ownershipTxt(site);
          const compute = site.compute!;
          return yield* Effect.gen(function* () {
            const alias = yield* (yield* DNS.resolve(Cloudflare.DNS.Adapter())).alias(
              "DomainAlias",
              {
                name: hostname,
                target: { hostname: Output.map(compute.appEndpointDomain, switchboardOf) },
              },
            );
            const customDomain = yield* CustomDomain("Domain", {
              app: compute,
              hostname: Output.map(
                Output.all(Output.of(alias as ResourceLike), Output.of(txt as ResourceLike)),
                () => hostname,
              ),
            });
            return { site, customDomain };
          }).pipe(Namespace.push("Site"));
        }),
      );
      const appId = released.site.compute!.appId;
      const rowsFor = getServiceUrls({ serviceId: appId }).pipe(
        Effect.map(({ data }) => data.filter((row) => trimDot(row.hostname) === hostname)),
      );
      const [recorded] = yield* rowsFor;
      expect(recorded?.logicalId).toBe(null);
      const workspaceId = (yield* getProject({ id: released.site.compute!.projectId })).data
        .workspace.id;
      const ownershipsOf = getWorkspaceDomainOwnerships({ workspaceId, domain: hostname }).pipe(
        Effect.map(({ data }) => data.filter((row) => row.domain === hostname)),
      );
      // Prisma made this domain ownership for the custom domain.
      const [prismaMade] = yield* ownershipsOf;
      expect(prismaMade).toBeDefined();

      // The upgrade the pull request tells users to do: the same `domain`,
      // adopted once, because Prisma made a domain ownership for the custom
      // domain that this stack did not create.
      const upgrade = Effect.gen(function* () {
        const site = yield* Prisma.Website.StaticSite("Site", {
          ...siteProps,
          domain: { name: hostname, dns: Cloudflare.DNS.Adapter() },
        });
        yield* ownershipTxt(site);
        return site;
      });
      const refused = yield* failureOf(stack.deploy(upgrade));
      expect(refused.errors.some((error) => error instanceof OwnedBySomeoneElse)).toBe(true);
      expect((yield* rowsFor).map((row) => row.id)).toEqual([recorded!.id]);

      const upgraded = yield* stack.deploy(upgrade.pipe(adopt(true)));
      expect(upgraded.domainOwnership!.domainOwnershipId).toBe(prismaMade!.id);
      expect((yield* ownershipsOf).map((row) => row.id)).toEqual([prismaMade!.id]);

      expect(upgraded.domain!.routingUrlId).toBe(recorded!.id);
      expect((yield* rowsFor).map((row) => row.id)).toEqual([recorded!.id]);
      expect(
        (yield* getDomain({ domainId: released.customDomain.customDomainId })).data.hostname,
      ).toBe(hostname);
      const published = yield* recordsUnder(zoneId, hostname);
      expect(published.map((record) => record.type).sort()).toEqual(["CNAME", "TXT"]);

      yield* stack.destroy();
      expect(yield* routingUrlGone(recorded!.id)).toBe("gone");
      expect(yield* recordsUnder(zoneId, hostname)).toEqual([]);
    }),
  {
    tags: [
      "provider:prisma",
      "provider:prisma:routingurl",
      "provider:prisma:customdomain",
      "provider:prisma:website",
      "provider:cloudflare",
      "provider:cloudflare:dns",
      "live",
    ],
    timeout: 900_000,
  },
);

test.provider.skipIf(process.env.ALCHEMY_RUN_LIVE_PRISMA_TESTS !== "true")(
  "Prisma.DomainOwnership proves a hostname that a CustomDomain then attaches",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* resolveZoneId;
      const hostname = `prisma-owned-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ZONE}`;
      const cwd = yield* siteFixture("alchemy-prisma-ownership-");

      const { project, site, ownership, domain } = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Prisma.Project("Project", { createDatabase: false });
          const site = yield* Prisma.Website.StaticSite("Site", {
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
            project,
          });
          const ownership = yield* Prisma.DomainOwnership("Ownership", {
            project,
            domain: hostname,
            dns: Cloudflare.DNS.Adapter(),
          });
          yield* Cloudflare.DNS.Record("DomainAlias", {
            zoneId,
            name: hostname,
            type: "CNAME",
            content: Output.map(site.compute!.appEndpointDomain, switchboardOf),
            proxied: false,
          });
          const domain = yield* Prisma.CustomDomain("Domain", {
            app: site.compute!,
            hostname,
            ownership,
          });
          return { project, site, ownership, domain };
        }),
      );

      expect(ownership.domain).toBe(hostname);
      expect(ownership.recordName).toBe(`_prisma-verification.${hostname}`);
      expect(ownership.recordValue).toMatch(/^prisma-verification=[0-9a-f]{64}$/);
      const recorded = yield* getDomainOwnership({
        domainOwnershipId: ownership.domainOwnershipId,
      });
      expect(recorded.data.domain).toBe(hostname);
      expect(recorded.data.workspaceId).toBe(project.workspaceId);
      expect(ownership.status).toBe("verified");
      expect(recorded.data.status).toBe("verified");

      const published = yield* dns.listRecords
        .items({ zoneId, name: { exact: ownership.recordName } })
        .pipe(Stream.runCollect);
      expect(Array.from(published).map((record) => record.content?.replaceAll('"', ""))).toEqual([
        ownership.recordValue,
      ]);

      const registered = yield* getDomain({ domainId: domain.customDomainId });
      expect(registered.data.appId).toBe(site.compute!.appId);
      expect(trimDot(registered.data.hostname)).toBe(hostname);

      // Redeploying unchanged proves nothing again.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const project = yield* Prisma.Project("Project", { createDatabase: false });
          const site = yield* Prisma.Website.StaticSite("Site", {
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
            project,
          });
          const ownership = yield* Prisma.DomainOwnership("Ownership", {
            project,
            domain: hostname,
            dns: Cloudflare.DNS.Adapter(),
          });
          yield* Cloudflare.DNS.Record("DomainAlias", {
            zoneId,
            name: hostname,
            type: "CNAME",
            content: Output.map(site.compute!.appEndpointDomain, switchboardOf),
            proxied: false,
          });
          yield* Prisma.CustomDomain("Domain", { app: site.compute!, hostname, ownership });
        }),
      );
      expect(plan.resources["Ownership/Ownership"]?.action).toBe("noop");

      yield* stack.destroy();

      expect(
        yield* getDomainOwnership({ domainOwnershipId: ownership.domainOwnershipId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        ),
      ).toBe("gone");
      expect(
        yield* getDomain({ domainId: domain.customDomainId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        ),
      ).toBe("gone");
      const leftover = yield* Effect.forEach([hostname, ownership.recordName], (name) =>
        dns.listRecords.items({ zoneId, name: { exact: name } }).pipe(Stream.runCollect),
      );
      expect(leftover.flatMap((records) => Array.from(records))).toEqual([]);
    }),
  {
    tags: [
      "provider:prisma",
      "provider:prisma:customdomain",
      "provider:prisma:domainownership",
      "provider:cloudflare",
      "provider:cloudflare:dns",
      "live",
    ],
    timeout: 900_000,
  },
);
