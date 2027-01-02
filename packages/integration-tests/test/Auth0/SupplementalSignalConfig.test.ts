import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as signals from "@distilled.cloud/auth0/unstable/auth0";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { auth0Api } from "./limit.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:supplementalsignalconfig", "live"];

const settings = signals.getSupplementalSignals({}).pipe(Effect.map((s) => ({ ...s })));

test.provider(
  "turn Akamai signals on and off, and restore the captured value on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* settings;
      const flipped = !(before.akamai_enabled ?? false);

      const first = yield* stack.deploy(
        Auth0.SupplementalSignalConfig("Signals", { akamaiEnabled: flipped }),
      );
      expect(first.akamaiEnabled).toBe(flipped);
      expect(first.captured).toEqual({ akamai_enabled: before.akamai_enabled ?? null });
      expect((yield* settings).akamai_enabled).toBe(flipped);

      // Update in place.
      const second = yield* stack.deploy(
        Auth0.SupplementalSignalConfig("Signals", { akamaiEnabled: !flipped }),
      );
      expect(second.akamaiEnabled).toBe(!flipped);
      expect((yield* settings).akamai_enabled).toBe(!flipped);

      // Back to the flipped value, so destroy has something to write back.
      yield* stack.deploy(Auth0.SupplementalSignalConfig("Signals", { akamaiEnabled: flipped }));
      expect((yield* settings).akamai_enabled).toBe(flipped);

      const provider = yield* Provider.findProvider(Auth0.SupplementalSignalConfig);
      expect(yield* provider.list()).toEqual([]);

      yield* stack.destroy();
      expect(yield* settings).toEqual(before);
    }),
  { tags, timeout: 120_000, exclusive: "auth0:tenant" },
);
