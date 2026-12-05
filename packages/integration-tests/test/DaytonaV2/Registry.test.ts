import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as registries from "@distilled.cloud/daytona-v2/registries";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });

// Out-of-band check through the list: the live `GET /registries/{host}` 404s.
const find = (host: string) =>
  registries.listRegistries.items({}).pipe(
    Stream.filter((r) => r.host === host),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
  );

test.provider(
  "create a v2 registry credential, update it in place, delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // The stage (`test_$USER`) may hold characters a hostname can't.
      const host = `alchemy-${stack.stage.toLowerCase().replace(/[^a-z0-9-]/g, "-")}.example.invalid`;
      const created = yield* stack.deploy(
        DaytonaV2.Registry("CustomReg", {
          host,
          username: "alchemy-ci",
          password: Redacted.make("token-v1"),
          description: "initial",
        }),
      );
      expect(created.host).toBe(host);
      expect(created.username).toBe("alchemy-ci");

      const observed = yield* find(host);
      expect(observed?.username).toBe("alchemy-ci");

      const updated = yield* stack.deploy(
        DaytonaV2.Registry("CustomReg", {
          host,
          username: "alchemy-ci-v2",
          password: Redacted.make("token-v2"),
          description: "rotated",
        }),
      );
      expect(updated.host).toBe(host);
      expect(updated.username).toBe("alchemy-ci-v2");
      expect(updated.description).toBe("rotated");

      yield* stack.destroy();
      expect(yield* find(host)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
