import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InvalidConvexProject } from "../bundle/errors.ts";

/** The parts of a hand-written app that a generated app does not read. */
const HAND_WRITTEN = ["convex", "convex.json"];

/**
 * The real path of `rootDir`. Fails when the folder has a hand-written
 * `convex/` folder or a `convex.json`: a generated app reads neither, and
 * nothing may be left out without a sign.
 */
export const refuseHandWritten = Effect.fn(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const real = yield* fs.realPath(path.resolve(rootDir));
  for (const name of HAND_WRITTEN) {
    const found = path.join(real, name);
    if (yield* fs.exists(found)) {
      return yield* new InvalidConvexProject({
        path: found,
        message: `${found} exists, and the declared functions supply the contents of the functions folder. Remove it, or remove those props to push the folder as it is.`,
      });
    }
  }
  return real;
});
