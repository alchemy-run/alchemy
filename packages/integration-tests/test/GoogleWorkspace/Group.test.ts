import * as GoogleWorkspace from "@alchemy.run/google-workspace";
import { delegated } from "@alchemy.run/google-workspace";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import * as Effect from "effect/Effect";
import { logLevel, runLifecycle, testEmail, waitUntilGroupGone } from "./common.ts";

const { test } = Test.make({ providers: GoogleWorkspace.providers() });

test.provider.skipIf(!runLifecycle)(
  "create, rename, update, and delete a group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const email = testEmail("alchemy-group", stack.stage);
      const renamed = testEmail("alchemy-group-renamed", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GoogleWorkspace.Group("Team", {
            email,
            name: "Alchemy Team",
            description: "created by alchemy",
          });
        }),
      );
      expect(created.email).toEqual(email);
      expect(created.name).toEqual("Alchemy Team");
      expect(created.groupId.length).toBeGreaterThan(0);

      const fetched = yield* directory
        .getGroups({ groupKey: created.groupId })
        .pipe(delegated("group"));
      expect(fetched.description).toEqual("created by alchemy");

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* GoogleWorkspace.Group("Team", {
            email: renamed,
            name: "Alchemy Team (renamed)",
            description: "updated by alchemy",
          });
        }),
      );
      expect(updated.groupId).toEqual(created.groupId);
      expect(updated.email).toEqual(renamed);

      const refetched = yield* directory
        .getGroups({ groupKey: created.groupId })
        .pipe(delegated("group"));
      expect(refetched.email).toEqual(renamed);
      expect(refetched.name).toEqual("Alchemy Team (renamed)");
      expect(refetched.description).toEqual("updated by alchemy");

      yield* stack.destroy();

      expect(yield* waitUntilGroupGone(created.groupId)).toEqual("gone");
    }).pipe(logLevel),
  { tags: ["provider:google-workspace", "live"], timeout: 120_000 },
);
