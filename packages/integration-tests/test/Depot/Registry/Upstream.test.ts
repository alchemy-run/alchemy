import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/registry";
import { renamedFrom } from "alchemy/Rename";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update an upstream registry URL and clear unmanaged credentials in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (upstreamUrl: string, name?: string) =>
        stack.deploy(Depot.Registry.Upstream("Upstream", { upstreamUrl, name }));
      const created = yield* deploy("https://ghcr.io");
      // Simulate an update that persisted credentials in Depot before its
      // response failed, leaving the stack's last applied props unchanged.
      const seeded = yield* Api.updateUpstreamRegistry({
        upstreamRegistryId: created.id,
        username: "alchemy-integration-test",
        password: "fixture-password",
      });
      expect(seeded.upstreamRegistry).toMatchObject({
        username: "alchemy-integration-test",
        hasPassword: true,
      });
      const updated = yield* deploy("https://quay.io", created.name);
      expect(updated.id).toBe(created.id);
      const { upstreamRegistries } = yield* Api.listUpstreamRegistries({});
      const current = upstreamRegistries.find(({ id }) => id === updated.id);
      expect(current?.upstreamUrl).toContain("quay.io");
      expect(current).toMatchObject({ username: "", hasPassword: false });
      expect((yield* deploy("https://quay.io")).id).toBe(created.id);
      const renamed = yield* stack.deploy(
        Depot.Registry.Upstream("Renamed", { upstreamUrl: "https://ghcr.io" }).pipe(
          renamedFrom("Upstream"),
        ),
      );
      expect(renamed).toMatchObject({ id: created.id, name: created.name });
      expect(renamed.upstreamUrl).toContain("ghcr.io");
      yield* stack.destroy();
      const after = yield* Api.listUpstreamRegistries({});
      expect(after.upstreamRegistries.some(({ id }) => id === updated.id)).toBe(false);
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);

test.provider.skipIf(!enabled)(
  "reject an unresolved mirror upstream change and recover with the original upstream",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (target: "primary" | "alternate", addAlternate = false) =>
        stack.deploy(
          Effect.gen(function* () {
            const primary = yield* Depot.Registry.Upstream("Primary", {
              upstreamUrl: "https://ghcr.io",
            });
            const alternate = addAlternate
              ? yield* Depot.Registry.Upstream("Alternate", { upstreamUrl: "https://quay.io" })
              : primary;
            const upstream = target === "alternate" ? alternate : primary;
            return yield* Depot.Registry.Repository("Mirror", {
              repository: `alchemy-depot-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}/mirror`,
              upstream: {
                upstreamRegistryId: upstream.id,
                upstreamRepository: "oras-project/oras",
              },
            });
          }),
        );
      const mirror = yield* deploy("primary");
      const conflict = yield* deploy("alternate", true).pipe(Effect.flip);
      expect(conflict).toMatchObject({
        _tag: "DepotProviderConflict",
        resource: "repository with an immutable upstream",
      });
      expect(yield* deploy("primary", true)).toEqual(mirror);
      yield* stack.destroy();
    }),
  { tags: ["provider:depot", "live"], timeout: 90_000 },
);
