import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: MotherDuck.providers() });

test.provider(
  "profile credentials reach the REST API and the MCP server",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { users } = yield* SDK.listUsers({ limit: 1 });
      expect(users.length).toBe(1);

      const info = yield* Mcp.getConnectionInfo({});
      expect(info.user?.username?.length).toBeGreaterThan(0);

      yield* stack.destroy();
    }),
  { tags: ["provider:motherduck", "live"], timeout: 60_000 },
);
