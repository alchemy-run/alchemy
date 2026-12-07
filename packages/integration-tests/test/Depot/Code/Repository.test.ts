import * as Depot from "@alchemy.run/depot";
import { expect } from "@alchemy.run/test";
import * as Api from "@distilled.cloud/depot/code";
import * as Effect from "effect/Effect";
import { enabled, test } from "../setup.ts";

test.provider.skipIf(!enabled)(
  "replace a standalone Depot Code repository when its name or branch changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (name: string, defaultBranch = "main") =>
        stack.deploy(Depot.Code.Repository("App", { name, defaultBranch }));
      const first = yield* deploy("alchemy-depot-code-test");
      const second = yield* deploy("alchemy-depot-code-replacement");
      expect(second.repositoryId).not.toBe(first.repositoryId);
      const fetched = yield* Api.getRepository({ repositoryId: second.repositoryId });
      expect(fetched.repository?.defaultBranch).toBe("main");
      const replaced = yield* Api.getRepository({ repositoryId: first.repositoryId }).pipe(
        Effect.flip,
      );
      expect(replaced._tag).toBe("DepotNotFound");

      const third = yield* deploy("alchemy-depot-code-replacement", "release");
      expect(third.repositoryId).not.toBe(second.repositoryId);
      const renamedBranch = yield* Api.getRepository({ repositoryId: third.repositoryId });
      expect(renamedBranch.repository?.defaultBranch).toBe("release");
      const oldBranch = yield* Api.getRepository({ repositoryId: second.repositoryId }).pipe(
        Effect.flip,
      );
      expect(oldBranch._tag).toBe("DepotNotFound");

      yield* stack.destroy();
      const missing = yield* Api.getRepository({ repositoryId: third.repositoryId }).pipe(
        Effect.flip,
      );
      expect(missing._tag).toBe("DepotNotFound");
    }),
  { timeout: 90_000 },
);
