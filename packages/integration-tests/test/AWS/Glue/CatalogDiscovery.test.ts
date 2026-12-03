import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as glue from "@distilled.cloud/aws/glue";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const readMode = glue.getCatalogDiscovery({}).pipe(Effect.map((r) => r.Mode ?? "OPTED_OUT"));

// Catalog discovery is one switch per account and Region, shared by every
// test in the account, so the case captures the mode it finds and asserts
// that destroy restores it.
describe(
  "AWS.Glue.CatalogDiscovery",
  { tags: ["provider:aws", "provider:aws:glue", "live"] },
  () => {
    test.provider(
      "opts in, opts out in place, and restores the prior mode on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const before = yield* readMode;

          const discovery = (mode?: AWS.Glue.CatalogDiscoveryMode) =>
            Effect.gen(function* () {
              const discovery = yield* AWS.Glue.CatalogDiscovery(
                "Discovery",
                mode === undefined ? {} : { mode },
              );
              return { mode: discovery.mode, priorMode: discovery.priorMode };
            });

          // The default opts the catalog in.
          const optedIn = yield* stack.deploy(discovery());
          expect(optedIn).toEqual({ mode: "OPTED_IN", priorMode: before });
          expect(yield* readMode).toBe("OPTED_IN");

          // Redeploying the same program has nothing to do.
          const unchanged = yield* stack.plan(discovery());
          expect(unchanged.resources.Discovery?.action).toBe("noop");

          // Opting out is an update of the one setting, and the captured prior
          // mode survives it.
          const optedOut = yield* stack.deploy(discovery("OPTED_OUT"));
          expect(optedOut).toEqual({ mode: "OPTED_OUT", priorMode: before });
          expect(yield* readMode).toBe("OPTED_OUT");

          const backIn = yield* stack.deploy(discovery("OPTED_IN"));
          expect(backIn).toEqual({ mode: "OPTED_IN", priorMode: before });
          expect(yield* readMode).toBe("OPTED_IN");

          yield* stack.destroy();
          expect(yield* readMode).toBe(before);
        }),
      { timeout: 180_000, exclusive: "aws:glue-catalog-discovery" },
    );
  },
);
