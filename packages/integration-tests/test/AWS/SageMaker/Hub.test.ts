import * as AWS from "@alchemy.run/aws";
import { Hub } from "@alchemy.run/aws/SageMaker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:sagemaker", "live"];

const findHub = (name: string) =>
  sagemaker
    .describeHub({ HubName: name })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));

const tagsOf = (arn: string) =>
  sagemaker
    .listTags({ ResourceArn: arn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

test.provider(
  "create hub, update settings and tags in place, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: {
        description: string;
        searchKeywords: string[];
        tags: Record<string, string>;
      }) =>
        Effect.gen(function* () {
          return yield* Hub("TestHub", { displayName: "Alchemy test hub", ...props });
        });

      const first = {
        description: "first",
        searchKeywords: ["alchemy", "test"],
        tags: { purpose: "alchemy-test", drop: "me" },
      };
      const hub = yield* stack.deploy(program(first));
      expect(hub.hubArn).toContain(":hub/");

      // out-of-band verification via distilled
      const created = yield* findHub(hub.hubName);
      expect(created?.HubDescription).toBe("first");
      expect(created?.HubDisplayName).toBe("Alchemy test hub");
      expect([...(created?.HubSearchKeywords ?? [])].sort()).toEqual(["alchemy", "test"]);
      const createdTags = yield* tagsOf(hub.hubArn);
      expect(createdTags["alchemy::id"]).toBe("TestHub");
      expect(createdTags.drop).toBe("me");

      // An unchanged redeploy plans nothing.
      const unchanged = yield* stack.plan(program(first));
      expect(unchanged.resources.TestHub?.action).toBe("noop");

      // Description, keywords and tags update the same hub.
      const updated = yield* stack.deploy(
        program({
          description: "second",
          searchKeywords: ["alchemy"],
          tags: { purpose: "alchemy-test", added: "yes" },
        }),
      );
      expect(updated.hubArn).toBe(hub.hubArn);
      const afterUpdate = yield* findHub(hub.hubName);
      expect(afterUpdate?.HubDescription).toBe("second");
      expect(afterUpdate?.HubSearchKeywords).toEqual(["alchemy"]);
      const updatedTags = yield* tagsOf(hub.hubArn);
      expect(updatedTags.added).toBe("yes");
      expect(updatedTags.drop).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findHub(hub.hubName)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);
