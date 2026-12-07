import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as secrets from "@distilled.cloud/daytona/v2/secrets";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (name: string) =>
  secrets.getSecret({ name }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** Secret names the provider lists; search lags a change by a few seconds. */
const listed = (until: (names: ReadonlyArray<string>) => boolean) =>
  Effect.gen(function* () {
    const provider = yield* Provider.findProvider(DaytonaV2.Secret);
    return (yield* provider.list()).map((s) => s.name);
  }).pipe(Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until, times: 15 }));

test.provider(
  "create a v2 secret, list it, update value/allowedDomains/description in place, delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Secret("Token", {
          value: Redacted.make("first"),
          description: "test token",
          allowedDomains: ["api.github.com"],
        }),
      );
      expect(created.allowedDomains).toEqual(["api.github.com"]);
      const observed = yield* secrets.getSecret({ name: created.name });
      expect(observed.allowed_domains).toEqual(["api.github.com"]);
      expect(observed.description).toBe("test token");
      expect(yield* listed((names) => names.includes(created.name))).toContain(created.name);

      const updated = yield* stack.deploy(
        DaytonaV2.Secret("Token", {
          value: Redacted.make("second"),
          description: "rotated",
          allowedDomains: ["api.github.com", "github.com"],
        }),
      );
      expect(updated.name).toBe(created.name);
      expect(updated.valueHash).not.toBe(created.valueHash);
      const after = yield* secrets.getSecret({ name: created.name });
      expect([...after.allowed_domains].sort()).toEqual(["api.github.com", "github.com"]);
      expect(after.description).toBe("rotated");

      yield* stack.destroy();
      expect(yield* find(created.name)).toBeUndefined();
      expect(yield* listed((names) => !names.includes(created.name))).not.toContain(created.name);
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
