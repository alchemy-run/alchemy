import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as images from "@distilled.cloud/daytona/v2/images";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: DaytonaV2.providers() });

const tags = ["provider:daytona-v2", "live"];

const find = (id: string) =>
  images.getImage({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

/** A user-chosen image name, unique per test stage so users and worktrees don't collide. */
const imageName = (stage: string, what: string) =>
  `alchemy-img-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${what}`;

test.provider(
  "pull a v2 registry image, keep it on redeploy, list it, delete it",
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

      // The provider lists through the search index, which can lag a fresh image.
      const provider = yield* Provider.findProvider(DaytonaV2.Image);
      const listed = yield* provider.list().pipe(
        Effect.map((all) => all.find((img) => img.imageId === created.imageId)),
        Effect.repeat({
          schedule: Schedule.spaced("1 second"),
          until: (found) => found !== undefined,
          times: 15,
        }),
      );
      expect(listed?.name).toBe(created.name);

      yield* stack.destroy();
      expect(yield* find(created.imageId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

// Daytona refuses to rename a named image (`PATCH /images/{id}` answers 409
// "renaming a named image is not supported"), so a new name replaces the
// image, creating the new one before deleting the old.
test.provider(
  "changing a named image's name replaces it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const first = imageName(stack.stage, "a");
      const second = imageName(stack.stage, "b");

      const created = yield* stack.deploy(
        DaytonaV2.Image("Named", { name: first, image: "alpine:3.20" }),
      );
      expect(created.name).toBe(first);

      const refused = yield* images
        .updateImage({ id: created.imageId, name: second })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("Conflict");
      expect((yield* find(created.imageId))?.name).toBe(first);

      const renamed = yield* stack.deploy(
        DaytonaV2.Image("Named", { name: second, image: "alpine:3.20" }),
      );
      expect(renamed.name).toBe(second);
      expect(renamed.imageId).not.toBe(created.imageId);
      expect((yield* find(renamed.imageId))?.name).toBe(second);
      expect(yield* find(created.imageId)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* find(renamed.imageId)).toBeUndefined();
    }),
  { tags, timeout: 120_000 },
);

// A mount capability bound to a sandbox without an image derives one FROM the
// platform's default image (found through the search index) plus the
// capability's install lines, built on Daytona and deleted with the sandbox.
test.provider(
  "a sandbox with a mount capability and no image boots from a derived image",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const sandbox = yield* stack.deploy(
        Effect.gen(function* () {
          const sandbox = yield* DaytonaV2.Sandbox("Derived", {});
          yield* sandbox.bind`Probe`({
            mounts: [{ id: "alchemy-probe", install: ["RUN echo derived > /etc/alchemy-derived"] }],
          });
          return sandbox;
        }),
      );
      const derivedImage = sandbox.derivedImage;
      if (derivedImage === undefined) return yield* Effect.die("no derived image");

      const derived = yield* find(derivedImage);
      expect(derived?.status).toBe("ready");
      const builds = yield* images.listImageBuilds
        .items({ id: derivedImage })
        .pipe(Stream.runCollect);
      expect(Array.from(builds, (b) => b.status)).toEqual(["succeeded"]);
      const booted = yield* sandboxes.getSandbox({ sandbox_id: sandbox.sandboxId });
      expect(booted.image?.id).toBe(derivedImage);

      yield* stack.destroy();
      expect(yield* find(derivedImage)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);
