import * as Dockerfile from "@alchemy.run/docker/Dockerfile";
import * as Modal from "@alchemy.run/modal";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as image from "@distilled.cloud/modal/image";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: Modal.providers() });

/** Whether Modal still has the image. */
const exists = (imageId: string) =>
  image.imageFromId({ imageId }).pipe(
    Effect.as(true),
    Effect.catchTag("ImageNotFound", () => Effect.succeed(false)),
  );

/** A tag of this stage's own, within Modal's 64 characters. */
const tagOf = (stage: string, name: string) =>
  `${name}-${stage.replaceAll(/[^A-Za-z0-9._-]/g, "-").slice(-50)}`;

/** The image a tag names, if it is published. */
const tagged = (tag: string) =>
  image.imageGetByTag({ tag }).pipe(
    Effect.map((found): string | undefined => found.imageId),
    Effect.catchTag("ImageNotFound", () => Effect.undefined),
  );

test.provider(
  "build an image, a warm base from it, and rebuild on change",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Modal.App("ImageApp", {});
          const base = yield* Modal.Image("Base", {
            app,
            image: "debian:bookworm-slim",
            commands: ["RUN echo base > /base.txt"],
          });
          const warm = yield* Modal.Image("Warm", {
            app,
            from: base,
            run: ["echo warm > /warm.txt"],
          });
          return { base, warm };
        }),
      );
      expect(deployed.base.imageId).toMatch(/^im-/);
      expect(deployed.warm.imageId).not.toBe(deployed.base.imageId);
      expect((yield* image.imageFromId({ imageId: deployed.warm.imageId })).imageId).toBe(
        deployed.warm.imageId,
      );

      const changed = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Modal.App("ImageApp", {});
          const base = yield* Modal.Image("Base", {
            app,
            image: "debian:bookworm-slim",
            commands: ["RUN echo changed > /base.txt"],
          });
          const warm = yield* Modal.Image("Warm", {
            app,
            from: base,
            run: ["echo warm > /warm.txt"],
          });
          return { base, warm };
        }),
      );
      expect(changed.base.imageId).not.toBe(deployed.base.imageId);
      expect(changed.warm.imageId).not.toBe(deployed.warm.imageId);

      yield* stack.destroy();
    }),
  { tags: ["provider:modal", "provider:modal:image", "live"], timeout: 600_000 },
);

test.provider(
  "a Dockerfile instruction Modal can't run fails at plan",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const result = yield* stack
        .deploy(
          Effect.gen(function* () {
            const app = yield* Modal.App("BadImageApp", {});
            return yield* Modal.Image("Bad", {
              app,
              dockerfile: Dockerfile.inline`
                FROM debian:bookworm-slim
                HEALTHCHECK CMD true
              `,
            });
          }),
        )
        .pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      expect(String(Result.isFailure(result) ? JSON.stringify(result.failure) : "")).toContain(
        "HEALTHCHECK",
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:modal", "provider:modal:image", "live"], timeout: 120_000 },
);

test.provider(
  "destroying an image leaves the build another image shares",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const recipe = {
        image: "debian:bookworm-slim",
        commands: ["RUN echo shared > /shared.txt"],
      };
      const keep = Effect.gen(function* () {
        const app = yield* Modal.App("KeepImageApp", {});
        return yield* Modal.Image("Keep", { app, ...recipe });
      });

      const both = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Modal.App("DropImageApp", {});
          return { keep: yield* keep, drop: yield* Modal.Image("Drop", { app, ...recipe }) };
        }),
      );
      // Modal builds a recipe once per workspace, whichever App asks.
      expect(both.drop.imageId).toBe(both.keep.imageId);

      yield* stack.deploy(keep);
      expect(yield* exists(both.keep.imageId)).toBe(true);
      yield* stack.destroy();
    }),
  { tags: ["provider:modal", "provider:modal:image", "live"], timeout: 300_000 },
);

test.provider(
  "destroying a warm base deletes its own snapshot and tag",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = tagOf(stack.stage, "warm");
      const deploy = (tag: string) =>
        stack.deploy(
          Effect.gen(function* () {
            const app = yield* Modal.App("WarmImageApp", {});
            const warm = { app, image: "debian:bookworm-slim", run: ["echo warm > /warm.txt"] };
            return {
              one: yield* Modal.Image("One", { ...warm, tag }),
              two: yield* Modal.Image("Two", warm),
            };
          }),
        );

      const first = yield* deploy(`${name}-1`);
      // The same setup twice is two snapshots, so each is its resource's own.
      expect(first.one.imageId).not.toBe(first.two.imageId);
      expect(yield* tagged(`${name}-1`)).toBe(first.one.imageId);

      const renamed = yield* deploy(`${name}-2`);
      expect(yield* tagged(`${name}-1`)).toBeUndefined();
      expect(yield* tagged(`${name}-2`)).toBe(renamed.one.imageId);

      yield* stack.destroy();
      expect(yield* tagged(`${name}-2`)).toBeUndefined();
      expect(yield* exists(renamed.one.imageId)).toBe(false);
      expect(yield* exists(renamed.two.imageId)).toBe(false);
    }),
  { tags: ["provider:modal", "provider:modal:image", "live"], timeout: 600_000 },
);

test.provider(
  "destroying a tagged build removes the tag and keeps the build",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const tag = tagOf(stack.stage, "build");
      const built = yield* stack.deploy(
        Effect.gen(function* () {
          const app = yield* Modal.App("TaggedImageApp", {});
          return yield* Modal.Image("Tagged", {
            app,
            image: "debian:bookworm-slim",
            commands: ["RUN echo tagged > /tagged.txt"],
            tag,
          });
        }),
      );
      expect(yield* tagged(tag)).toBe(built.imageId);
      yield* stack.destroy();
      expect(yield* tagged(tag)).toBeUndefined();
      expect(yield* exists(built.imageId)).toBe(true);
    }),
  { tags: ["provider:modal", "provider:modal:image", "live"], timeout: 300_000 },
);
