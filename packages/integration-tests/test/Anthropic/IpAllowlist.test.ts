import * as Anthropic from "@alchemy.run/anthropic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: Anthropic.providers() });

const anthropicBeta = ["admin-ip-allowlist-2026-10-22"];
const observe = organizations.getIpAllowlist({ anthropicBeta }).pipe(Anthropic.asAdmin);

// The addresses are documentation ranges (RFC 5737) nobody sends from.
const OFFICE = "203.0.113.0/24";
const PRODUCTION = "198.51.100.7/32";

// The organization has one allowlist. The list only matters while it is
// enforced, which is switched in the Console: the suite changes the list
// only while enforcement is off, where no request can be shut out.
test.provider(
  "replace the organization's IP allowlist, change it, and put the old list back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* observe;
      // Never touch a list that is being enforced.
      expect(before.enforcement.type).toBe("disabled");
      const rangesBefore = [...before.ip_ranges].sort();

      const program = (ipRanges: string[]) =>
        Effect.gen(function* () {
          return yield* Anthropic.IpAllowlist("Allowed", { ipRanges });
        });

      const set = yield* stack.deploy(program([OFFICE]));
      expect(set.ipRanges).toEqual([OFFICE]);
      expect(set.enforced).toBe(false);
      expect(set.ipRangesBefore).toEqual(rangesBefore);
      expect((yield* observe).ip_ranges).toEqual([OFFICE]);

      const plan = yield* stack.plan(program([OFFICE]));
      expect(plan.resources.Allowed?.action).toBe("noop");

      // A range added and the list replaced whole.
      const widened = yield* stack.deploy(program([OFFICE, PRODUCTION]));
      expect(widened.ipRanges).toEqual([PRODUCTION, OFFICE].sort());
      expect(widened.ipRangesBefore).toEqual(rangesBefore);
      expect([...(yield* observe).ip_ranges].sort()).toEqual([PRODUCTION, OFFICE].sort());

      yield* stack.destroy();
      const after = yield* observe;
      expect([...after.ip_ranges].sort()).toEqual(rangesBefore);
      expect(after.enforcement.type).toBe("disabled");
    }),
  { tags: ["provider:anthropic", "live"], timeout: 120_000, exclusive: "anthropic:ip-allowlist" },
);
