import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as images from "@distilled.cloud/daytona/v2/images";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const find = (id: string) =>
  images.getImage({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

test.provider(
  "pull a v2 registry image, keep it on redeploy, delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(
        DaytonaV2.Image("Alpine", {
          image: "alpine:3.20",
        }),
      );
      expect(created.status).toBe("ready");
      const observed = yield* find(created.imageId);
      expect(observed?.status).toBe("ready");

      const again = yield* stack.deploy(
        DaytonaV2.Image("Alpine", {
          image: "alpine:3.20",
        }),
      );
      expect(again.imageId).toBe(created.imageId);

      yield* stack.destroy();
      expect(yield* find(created.imageId)).toBeUndefined();
    }),
  { tags: ["provider:daytona-v2", "live"], timeout: 120_000 },
);
