import { resolve4 } from "node:dns/promises";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import * as Prisma from "@alchemy.run/prisma";
import {
  type RoutingUrlHostnameChangeRefused,
  RoutingUrlHostnameTaken,
  RoutingUrlInvalidHostname,
} from "@alchemy.run/prisma/RoutingUrl";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { getProject } from "@distilled.cloud/prisma/management";
import {
  createServiceUrl,
  deleteUrl,
  getUrl,
  getWorkspaceDomainOwnerships,
  updateUrl,
} from "@distilled.cloud/prisma/unstable/management";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { cloneFixture } from "../Cloudflare/Utils/Fixture.ts";
import {
  checkOnceThenPollUntilActive,
  expectGone,
  expectProjectGone,
  failureOf,
  forgetState,
  pollUntilActive,
  switchboardOf,
  waitForAuthoritativeRecords,
} from "./fixtures/Live.ts";

const refusalOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  failureOf(effect).pipe(
    Effect.map(({ errors }) =>
      errors.find((error): error is RoutingUrlHostnameChangeRefused =>
        Predicate.isTagged(error, "RoutingUrlHostnameChangeRefused"),
      ),
    ),
  );

const live = Test.make({ providers: Prisma.providers() });

const liveTags = [
  "live",
  "provider:prisma",
  "provider:prisma:routingurl",
  "provider:prisma:app",
  "provider:prisma:project",
];

/** A hostname under `example.com` that is unique to this test and stage. */
const liveHostname = (stack: Test.ScratchStack, label: string) =>
  `${label}-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.example.com`;

const observeUrl = (id: string) => getUrl({ id }).pipe(Effect.map(({ data }) => data));

const expectUrlGone = (id: string) =>
  expectGone(
    getUrl({ id }).pipe(
      Effect.as(false),
      Effect.catchTag("NotFound", () => Effect.succeed(true)),
    ),
  );

/** The domain ownerships Prisma holds for exactly `domain`. */
const ownershipsFor = (projectId: string, domain: string) =>
  Effect.gen(function* () {
    const workspaceId = (yield* getProject({ id: projectId })).data.workspace.id;
    const { data } = yield* getWorkspaceDomainOwnerships({ workspaceId, domain });
    return { workspaceId, ownerships: data.filter((row) => row.domain === domain) };
  });

/** Without `createDomainOwnership`, Prisma creates no domain ownership for the test's hostnames. */
const expectNoOwnerships = (workspaceId: string, domains: ReadonlyArray<string>) =>
  Effect.forEach(domains, (domain) =>
    getWorkspaceDomainOwnerships({ workspaceId, domain }).pipe(
      Effect.tap(({ data }) =>
        Effect.sync(() => expect(data.filter((row) => row.domain === domain)).toEqual([])),
      ),
    ),
  );

/** A row made outside the stack, deleted when the test's scope closes. */
const madeByHand = (request: Parameters<typeof createServiceUrl>[0]) =>
  Effect.acquireRelease(createServiceUrl(request).pipe(Effect.map(({ data }) => data)), (row) =>
    deleteUrl({ id: row.id }).pipe(
      Effect.catchTag("NotFound", () => Effect.void),
      Effect.orDie,
    ),
  );

const twoApps = Effect.gen(function* () {
  const project = yield* Prisma.Project("Project", { createDatabase: false });
  const web = yield* Prisma.App("Web", { project });
  const admin = yield* Prisma.App("Admin", { project });
  return { project, web, admin };
});

live.test.provider(
  "saves a RoutingUrl with no DNS, redeploys without an update, moves it to another App, and destroy deletes it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = liveHostname(stack, "rul-life");
      const declare = (app: "web" | "admin") =>
        Effect.gen(function* () {
          const apps = yield* twoApps;
          const url = yield* Prisma.RoutingUrl("Url", { app: apps[app], hostname });
          return { ...apps, url };
        });

      const first = yield* stack.deploy(declare("web"));
      const created = yield* observeUrl(first.url.routingUrlId);
      expect(created.status).toBe("pending");
      expect(created.hostname).toBe(hostname);
      expect(created.serviceId).toBe(first.web.appId);
      expect(created.logicalId).toBe("Url");
      expect(created.firstUnmetCondition).not.toBe(null);
      expect(created.records.map((record) => record.type).sort()).toEqual(["CNAME", "TXT"]);
      // Account cleanup finds rows through the provider's list.
      const routingUrlType = Prisma.RoutingUrlResources.find(
        (resource) => resource.Type === "Prisma.RoutingUrl",
      )!;
      const listed = yield* (yield* Provider.findProvider(routingUrlType)).list!();
      expect(listed.map((row) => row.routingUrlId)).toContain(first.url.routingUrlId);

      yield* stack.deploy(declare("web"));
      expect((yield* observeUrl(first.url.routingUrlId)).updatedAt).toBe(created.updatedAt);

      const moved = yield* stack.deploy(declare("admin"));
      expect(moved.url.routingUrlId).toBe(first.url.routingUrlId);
      const observed = yield* observeUrl(first.url.routingUrlId);
      expect(observed.serviceId).toBe(first.admin.appId);
      expect(observed.hostname).toBe(hostname);

      const { workspaceId, ownerships } = yield* ownershipsFor(first.project.projectId, hostname);
      // The create sends createDomainOwnership: false, so Prisma creates none.
      expect(ownerships).toEqual([]);
      yield* stack.destroy();
      yield* expectUrlGone(first.url.routingUrlId);
      yield* expectProjectGone(first.project.projectId);
      yield* expectNoOwnerships(workspaceId, [hostname]);
    }),
  { tags: liveTags, timeout: 300_000 },
);

live.test.provider(
  "changes a pending RoutingUrl's hostname in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = liveHostname(stack, "rul-before");
      const after = liveHostname(stack, "rul-after");
      const declare = (hostname: string) =>
        Effect.gen(function* () {
          const project = yield* Prisma.Project("Project", { createDatabase: false });
          const app = yield* Prisma.App("Web", { project });
          const url = yield* Prisma.RoutingUrl("Url", { app, hostname });
          return { project, url };
        });

      const first = yield* stack.deploy(declare(before));
      const second = yield* stack.deploy(declare(after));

      expect(second.url.routingUrlId).toBe(first.url.routingUrlId);
      const observed = yield* observeUrl(first.url.routingUrlId);
      expect(observed.hostname).toBe(after);
      expect(observed.status).toBe("pending");

      const { workspaceId } = yield* ownershipsFor(first.project.projectId, after);
      yield* stack.destroy();
      yield* expectUrlGone(first.url.routingUrlId);
      yield* expectNoOwnerships(workspaceId, [before, after]);
    }),
  { tags: liveTags, timeout: 300_000 },
);

live.test.provider(
  "finds its own row again after losing its state, and refuses another App's row with the same logicalId without --adopt",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = liveHostname(stack, "rul-own");
      const otherHostname = liveHostname(stack, "rul-other-stage");
      const declare = Effect.gen(function* () {
        const apps = yield* twoApps;
        const url = yield* Prisma.RoutingUrl("Url", { app: apps.web, hostname });
        return { ...apps, url };
      });

      const first = yield* stack.deploy(declare);
      const { workspaceId } = yield* ownershipsFor(first.project.projectId, hostname);
      yield* forgetState(stack, "Url");
      const found = yield* stack.deploy(declare);
      expect(found.url.routingUrlId).toBe(first.url.routingUrlId);

      // Another stage of this stack on the same Branch: its own App, its own
      // hostname, the same resource path.
      yield* stack.deploy(
        Effect.gen(function* () {
          yield* twoApps;
        }),
      );
      const otherStage = yield* madeByHand({
        serviceId: first.admin.appId,
        hostname: otherHostname,
        logicalId: "Url",
      });

      const refused = yield* failureOf(
        stack.deploy(
          Effect.gen(function* () {
            const apps = yield* twoApps;
            return yield* Prisma.RoutingUrl("Url", { app: apps.web, hostname });
          }),
        ),
      );
      expect(refused.errors.some((error) => error instanceof OwnedBySomeoneElse)).toBe(true);
      const untouched = yield* observeUrl(otherStage.id);
      expect(untouched.serviceId).toBe(first.admin.appId);
      expect(untouched.hostname).toBe(otherHostname);

      yield* stack.destroy();
      yield* expectNoOwnerships(workspaceId, [hostname, otherHostname]);
    }).pipe(Effect.scoped),
  { tags: liveTags, timeout: 300_000 },
);

live.test.provider(
  "turns Prisma's real refusals into typed errors",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = liveHostname(stack, "rul-refused");
      const second = liveHostname(stack, "rul-refused-2");
      const { project, web, admin, url } = yield* stack.deploy(
        Effect.gen(function* () {
          const apps = yield* twoApps;
          const url = yield* Prisma.RoutingUrl("Url", { app: apps.web, hostname });
          return { ...apps, url };
        }),
      );
      const { workspaceId } = yield* ownershipsFor(project.projectId, hostname);
      const tagOf = <A, E extends { _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.flip,
          Effect.map((error) => error._tag),
        );

      // Through the resource: Prisma's 422 for a hostname it refuses.
      const invalid = yield* failureOf(
        stack.deploy(
          Effect.gen(function* () {
            const apps = yield* twoApps;
            yield* Prisma.RoutingUrl("Url", { app: apps.web, hostname });
            return yield* Prisma.RoutingUrl("Wildcard", {
              app: apps.admin,
              hostname: `*.${hostname}`,
            });
          }),
        ),
      );
      expect(invalid.errors.some((error) => error instanceof RoutingUrlInvalidHostname)).toBe(true);

      // Through the resource: another row on the Branch has the hostname.
      const taken = yield* failureOf(
        stack.deploy(
          Effect.gen(function* () {
            const apps = yield* twoApps;
            yield* Prisma.RoutingUrl("Url", { app: apps.web, hostname });
            return yield* Prisma.RoutingUrl("Copy", { app: apps.admin, hostname });
          }),
        ),
      );
      expect(taken.errors.some((error) => error instanceof RoutingUrlHostnameTaken)).toBe(true);

      // Prisma's own answers, read through the SDK, match the generated errors.
      // A create resent after its reply was lost is refused this way, and the
      // provider then finds the row the first one made.
      expect(
        yield* tagOf(createServiceUrl({ serviceId: web.appId, hostname, logicalId: "Url" })),
      ).toBe("RoutingUrlLogicalIdTaken");
      expect(
        yield* tagOf(
          createServiceUrl({ serviceId: admin.appId, hostname: second, logicalId: "Url" }),
        ),
      ).toBe("RoutingUrlLogicalIdTaken");
      expect(
        yield* tagOf(createServiceUrl({ serviceId: admin.appId, hostname: `*.${second}` })),
      ).toBe("RoutingUrlInvalidHostname");
      expect(yield* tagOf(updateUrl({ id: url.routingUrlId, hostname: `*.${second}` }))).toBe(
        "RoutingUrlInvalidHostname",
      );
      const other = yield* madeByHand({
        serviceId: admin.appId,
        hostname: second,
        logicalId: "Other",
      });
      expect(yield* tagOf(updateUrl({ id: other.id, logicalId: "Url" }))).toBe(
        "RoutingUrlLogicalIdTaken",
      );
      expect(web.appId).not.toBe(admin.appId);

      yield* stack.destroy();
      yield* expectUrlGone(url.routingUrlId);
      yield* expectNoOwnerships(workspaceId, [hostname, second]);
    }).pipe(Effect.scoped),
  { tags: liveTags, timeout: 300_000 },
);

live.test.provider(
  "with dns, refuses a wildcard or malformed hostname before anything is published",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      for (const hostname of ["*.example.com", "not a hostname"]) {
        const refused = yield* failureOf(
          stack.deploy(
            Prisma.RoutingUrl("Url", { app: "svc-1", hostname, dns: Cloudflare.DNS.Adapter() }),
          ),
        );
        expect(refused.errors.some((error) => error instanceof RoutingUrlInvalidHostname)).toBe(
          true,
        );
      }
      yield* stack.destroy();
    }),
  { tags: liveTags, timeout: 120_000 },
);

live.test.provider(
  "takes over a row with no logicalId on its own App and hostname without --adopt, as Prisma's backfill of a custom domain leaves",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = liveHostname(stack, "rul-backfill");
      const apps = Effect.gen(function* () {
        const project = yield* Prisma.Project("Project", { createDatabase: false });
        const web = yield* Prisma.App("Web", { project });
        return { project, web };
      });
      const { project, web } = yield* stack.deploy(apps);
      const backfilled = yield* madeByHand({ serviceId: web.appId, hostname });
      expect(backfilled.logicalId).toBe(null);

      const { url } = yield* stack.deploy(
        Effect.gen(function* () {
          const { web } = yield* apps;
          const url = yield* Prisma.RoutingUrl("Url", { app: web, hostname });
          return { url };
        }),
      );
      expect(url.routingUrlId).toBe(backfilled.id);
      expect((yield* observeUrl(backfilled.id)).logicalId).toBe("Url");

      const { workspaceId } = yield* ownershipsFor(project.projectId, hostname);
      yield* stack.destroy();
      yield* expectUrlGone(backfilled.id);
      yield* expectNoOwnerships(workspaceId, [hostname]);
    }).pipe(Effect.scoped),
  { tags: liveTags, timeout: 300_000 },
);

live.test.provider(
  "with createDomainOwnership, Prisma creates an unverified domain ownership that a Prisma.DomainOwnership takes over only with adopt(true)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = liveHostname(stack, "rul-creates");
      const declare = (ownership: "none" | "declared" | "adopted") =>
        Effect.gen(function* () {
          const project = yield* Prisma.Project("Project", { createDatabase: false });
          const app = yield* Prisma.App("Web", { project });
          const url = yield* Prisma.RoutingUrl("Url", {
            app,
            hostname,
            createDomainOwnership: true,
          });
          if (ownership === "none") return { project, url, ownership: undefined };
          const declared = Prisma.DomainOwnership("Ownership", { project, domain: hostname });
          return {
            project,
            url,
            ownership: yield* ownership === "adopted" ? declared.pipe(adopt(true)) : declared,
          };
        });

      const first = yield* stack.deploy(declare("none"));
      expect(first.url.state).toBe("not_verified");
      expect(first.url.records.map((record) => record.type).sort()).toEqual(["CNAME", "TXT"]);
      const { workspaceId, ownerships } = yield* ownershipsFor(first.project.projectId, hostname);
      expect(ownerships.map((row) => row.status)).toEqual(["unverified"]);

      const refused = yield* failureOf(stack.deploy(declare("declared")));
      expect(refused.errors.some((error) => error instanceof OwnedBySomeoneElse)).toBe(true);

      const adopted = yield* stack.deploy(declare("adopted"));
      expect(adopted.ownership?.domainOwnershipId).toBe(ownerships[0]?.id);

      yield* stack.destroy();
      yield* expectUrlGone(first.url.routingUrlId);
      yield* expectNoOwnerships(workspaceId, [hostname]);
    }),
  { tags: [...liveTags, "provider:prisma:domainownership"], timeout: 300_000 },
);

const ZONE = "alchemy-test-2.us";

const liveDns = Test.make({
  providers: Layer.mergeAll(Prisma.providers(), Cloudflare.providers()),
});

/**
 * The test zone's apex already serves other tests, so the address path a
 * zone apex takes (A records holding the switchboard's addresses, as an
 * ALIAS, ANAME or flattened CNAME gives) is exercised on a subdomain.
 */
liveDns.test.provider.skipIf(process.env.ALCHEMY_RUN_LIVE_PRISMA_TESTS !== "true")(
  "changes a serving hostname to one whose A records hold the switchboard's addresses, after refusing it without them",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { accountId } = yield* yield* CloudflareEnvironment;
      const zone = yield* findZoneByName({ accountId, name: ZONE });
      if (!zone) return yield* Effect.die(new Error(`zone "${ZONE}" not found`));
      const base = `prisma-url-${stack.stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.${ZONE}`;
      const first = `a.${base}`;
      const second = `b.${base}`;
      const path = yield* Path.Path;
      const cwd = yield* cloneFixture(
        path.resolve(import.meta.dirname, "../Cloudflare/Website/staticsite-fixture"),
        {
          prefix: "alchemy-prisma-routing-url-",
          tempRoot: path.resolve(import.meta.dirname, "../../.tmp"),
          entries: ["src", "build.sh"],
        },
      );

      const urlStack = (hostname: string, addresses: ReadonlyArray<string> = []) =>
        Effect.gen(function* () {
          const project = yield* Prisma.Project("Project", { createDatabase: false });
          const site = yield* Prisma.Website.StaticSite("Site", {
            cwd,
            command: "bash build.sh",
            shell: true,
            outdir: "dist",
            project,
          });
          yield* Prisma.DomainOwnership("Ownership", {
            project,
            domain: `*.${base}`,
            dns: Cloudflare.DNS.Adapter(),
          });
          yield* Cloudflare.DNS.Record("FirstAlias", {
            zoneId: zone.id,
            name: first,
            type: "CNAME",
            content: Output.map(site.compute!.appEndpointDomain, switchboardOf),
            proxied: false,
          });
          for (const [index, address] of addresses.entries()) {
            yield* Cloudflare.DNS.Record(`SecondAddress${index}`, {
              zoneId: zone.id,
              name: second,
              type: "A",
              content: address,
              proxied: false,
            });
          }
          const url = yield* Prisma.RoutingUrl("Url", { app: site.compute!, hostname });
          return { site, url };
        });

      const { site, url } = yield* stack.deploy(urlStack(first));
      // The CNAME is published in the same deploy, possibly after Prisma first looked.
      yield* waitForAuthoritativeRecords(ZONE, [
        { name: first, value: switchboardOf(site.compute!.appEndpointDomain) },
      ]);
      expect((yield* checkOnceThenPollUntilActive(url.routingUrlId)).status).toBe("active");

      const refused = yield* refusalOf(stack.deploy(urlStack(second)));
      expect(refused?.switchboardDns).toBe("absent");
      expect(refused?.records.map((record) => record.type)).toEqual(["CNAME"]);
      expect((yield* getUrl({ id: url.routingUrlId })).data.hostname).toBe(first);

      const switchboard = switchboardOf(site.compute!.appEndpointDomain);
      const addresses = yield* Effect.tryPromise(() => resolve4(switchboard)).pipe(Effect.orDie);
      const moved = yield* stack.deploy(urlStack(second, addresses));
      expect(moved.url.hostname).toBe(second);
      expect((yield* getUrl({ id: url.routingUrlId })).data.hostname).toBe(second);
      // The change was saved only once the new records were seen.
      const serving = yield* pollUntilActive(url.routingUrlId);
      expect(serving.firstUnmetCondition).not.toBe("dnsPointsAtSwitchboard");
      expect(serving.status).toBe("active");

      yield* stack.destroy();
      expect(
        yield* getUrl({ id: url.routingUrlId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
        ),
      ).toBe("gone");
    }),
  {
    tags: [
      "live",
      "provider:prisma",
      "provider:prisma:routingurl",
      "provider:prisma:domainownership",
      "provider:cloudflare",
      "provider:cloudflare:dns",
    ],
    timeout: 900_000,
  },
);
