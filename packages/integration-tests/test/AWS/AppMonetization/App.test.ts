import * as AWS from "@alchemy.run/aws";
import { App } from "@alchemy.run/aws/AppMonetization";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import * as Effect from "effect/Effect";
import { assertAppDeleted, pin, tags } from "./testing.ts";

const { test } = Test.make({ providers: AWS.providers() });

// Ungated typed-error probe: the provider's read and delete paths depend on
// this tag being in the distilled error union.
test.provider(
  "getApp on a nonexistent id fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        pin(appmonetization.getApp({ appId: "alchemy-no-such-app" })),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "create, update in place, and delete an app",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const app = yield* stack.deploy(
        App("Riddles", {
          description: "alchemy app monetization test",
          tags: { purpose: "alchemy-test" },
        }),
      );
      expect(app.appId).toBeTruthy();
      expect(app.appArn).toBe(
        `arn:aws:appmonetization:us-east-2:${app.appArn.split(":")[4]}:apps/${app.appId}`,
      );

      // Out-of-band verification via distilled.
      const observed = yield* pin(appmonetization.getApp({ appId: app.appId }));
      expect(observed.app.name).toBe(app.appName);
      expect(observed.app.description).toBe("alchemy app monetization test");
      expect(observed.app.status).toBe("ACTIVE");
      const observedTags = yield* pin(
        appmonetization.listTagsForResource({ resourceArn: app.appArn }),
      );
      expect(observedTags.tags.purpose).toBe("alchemy-test");

      // An unchanged program plans nothing.
      const unchanged = yield* stack.plan(
        App("Riddles", {
          description: "alchemy app monetization test",
          tags: { purpose: "alchemy-test" },
        }),
      );
      expect(unchanged.resources.Riddles?.action).toBe("noop");

      // Rename, drop the description, and swap a tag: all in place.
      const renamed = `riddles-${stack.stage}`;
      const updated = yield* stack.deploy(
        App("Riddles", { name: renamed, tags: { phase: "two" } }),
      );
      expect(updated.appId).toBe(app.appId);
      expect(updated.appArn).toBe(app.appArn);
      expect(updated.appName).toBe(renamed);

      const reobserved = yield* pin(appmonetization.getApp({ appId: app.appId }));
      expect(reobserved.app.name).toBe(renamed);
      expect(reobserved.app.description ?? "").toBe("");
      const reobservedTags = yield* pin(
        appmonetization.listTagsForResource({ resourceArn: app.appArn }),
      );
      expect(reobservedTags.tags.phase).toBe("two");
      expect(reobservedTags.tags.purpose).toBeUndefined();

      yield* stack.destroy();
      yield* assertAppDeleted(app.appId);
    }),
  { tags, timeout: 120_000 },
);
