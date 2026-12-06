import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/registry";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "update an upstream registry URL in place",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (upstreamUrl: string) =>
        stack.deploy(Depot.Registry.Upstream("Upstream", { upstreamUrl }));
      const created = yield* deploy("https://ghcr.io");
      const updated = yield* deploy("https://quay.io");
      expect(updated.id).toBe(created.id);
      const { upstreamRegistries } = yield* Api.listUpstreamRegistries({});
      expect(upstreamRegistries.find(({ id }) => id === updated.id)?.upstreamUrl).toContain(
        "quay.io",
      );
      yield* stack.destroy();
      const after = yield* Api.listUpstreamRegistries({});
      expect(after.upstreamRegistries.some(({ id }) => id === updated.id)).toBe(false);
    }),
  { timeout: 90_000 },
);
