import * as Polar from "@alchemy.run/polar";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { organizationDomainsList, organizationsListEmbedHosts } from "@distilled.cloud/polar";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { polarSandbox } from "./limit.ts";

const { test } = Test.make({ providers: Polar.providers() });

const tags = ["provider:polar", "provider:polar:organization", "live"];

// Hosts and domains are per organization: derive them from the stage so
// users and worktrees sharing the sandbox organization don't collide.
const label = (stage: string) =>
  stage
    .replace(/[^a-z0-9]/gi, "-")
    .toLowerCase()
    .slice(-40);

test.provider(
  "embed hosts are added, replaced, and removed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const host = `${label(stack.stage)}.alchemy-test.dev`;

      const created = yield* stack.deploy(Polar.EmbedHost("Site", { host }));
      const hosts = () =>
        organizationsListEmbedHosts({ id: created.organizationId }).pipe(
          Effect.map((list) => [...list.hosts]),
        );
      expect(yield* hosts()).toContain(host);

      const replaced = yield* stack.deploy(Polar.EmbedHost("Site", { host: `*.${host}` }));
      expect(replaced.host).toEqual(`*.${host}`);
      expect(yield* hosts()).toContain(`*.${host}`);
      expect(yield* hosts()).not.toContain(host);

      yield* stack.destroy();
      expect(yield* hosts()).not.toContain(`*.${host}`);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);

test.provider(
  "organization domain exposes its verification record",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const domain = `${label(stack.stage)}.alchemy-test.dev`;

      const created = yield* stack.deploy(Polar.OrganizationDomain("Domain", { domain }));
      expect(created.domain).toEqual(domain);
      expect(created.verificationRecordName.length).toBeGreaterThan(0);
      expect(created.verifiedAt).toBeUndefined();

      // A second deploy re-checks verification without failing.
      const again = yield* stack.deploy(Polar.OrganizationDomain("Domain", { domain }));
      expect(again.id).toEqual(created.id);

      const listed = () =>
        organizationDomainsList.items({ id: created.organizationId }).pipe(
          Stream.runCollect,
          Effect.map((all) => Array.from(all, (d) => d.domain)),
        );
      expect(yield* listed()).toContain(domain);

      yield* stack.destroy();
      expect(yield* listed()).not.toContain(domain);
    }),
  { tags, timeout: 120_000, exclusive: polarSandbox },
);
