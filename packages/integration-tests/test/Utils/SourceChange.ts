import { expect } from "@alchemy.run/test";
import type { ScratchStack } from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { cloneFixture } from "../Cloudflare/Utils/Fixture.ts";

/**
 * Deploy a program host whose only change between deploys is the source of a
 * module its entry imports, and check that the change plans and applies as an
 * in-place `update`.
 *
 * `fixture` is a directory holding `marker.ts`
 * (`export const sourceChangeMarker = "source-v1";`) and an entry module whose
 * default export is the declaration to deploy — the host class, or an Effect
 * that yields it with whatever it depends on. The directory is copied into the
 * gitignored `packages/integration-tests/.tmp` and the copy is edited, so the
 * checked-in fixture never changes and the copy's imports resolve like the
 * original's.
 *
 * Returns the host's attributes from the first and the second deploy.
 */
export const expectSourceChangeUpdates = Effect.fn(function* <Attrs = any>(
  stack: ScratchStack,
  options: {
    /** `new URL("./fixtures/source-change", import.meta.url)` */
    readonly fixture: URL;
    /** The logical ID of the host in the fixture. */
    readonly resource: string;
    /** The entry module in `fixture`. @default "service.ts" */
    readonly entry?: string;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fixtureDir = yield* cloneFixture(yield* path.fromFileUrl(options.fixture), {
    prefix: `alchemy-source-change-${options.resource}-`,
    tempRoot: yield* path.fromFileUrl(new URL("../../.tmp", import.meta.url)),
  });
  return yield* Effect.gen(function* () {
    const fixture = yield* Effect.promise(
      () =>
        import(path.join(fixtureDir, options.entry ?? "service.ts")) as Promise<{
          default: Effect.Effect<Attrs, any, any>;
        }>,
    );
    const declaration = Effect.gen(function* () {
      return yield* fixture.default;
    });
    const actionOf = Effect.fn(function* () {
      const plan = yield* stack.plan(declaration);
      return (plan.resources as Record<string, { action: string } | undefined>)[options.resource]
        ?.action;
    });

    const created = (yield* stack.deploy(declaration)) as Attrs;
    expect(yield* actionOf()).toBe("noop");

    yield* fs.writeFileString(
      path.join(fixtureDir, "marker.ts"),
      'export const sourceChangeMarker = "source-v2";\n',
    );
    expect(yield* actionOf()).toBe("update");

    const updated = (yield* stack.deploy(declaration)) as Attrs;
    expect(yield* actionOf()).toBe("noop");
    return { created, updated };
  }).pipe(Effect.ensuring(fs.remove(fixtureDir, { recursive: true }).pipe(Effect.ignore)));
});
