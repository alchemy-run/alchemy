import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { InvalidConvexProject } from "../bundle/errors.ts";
import { cliRulesOf } from "../bundle/toolchain.ts";
import { type NodeOptions } from "./modules.ts";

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
        message: `${found} exists, and \`modules\` and the other props of the app stand for the functions folder. They do not read it. Remove it, or remove those props to push the folder as it is.`,
      });
    }
  }
  return real;
});

/**
 * Stops for an option of `node` that the app's `convex` version does not
 * know. Convex's own CLI of that version would leave it out of the request.
 */
export const checkNodeOptions = Effect.fn(function* (
  node: NodeOptions | undefined,
  convexVersion: string,
) {
  if (node?.defaultMemoryMb !== undefined && !cliRulesOf(convexVersion).nodeDefaultMemory) {
    return yield* new InvalidConvexProject({
      path: "node.defaultMemoryMb",
      message: `\`node.defaultMemoryMb\` needs convex 1.51.0 or later, and the app has convex ${convexVersion}. Raise the convex version of the app, or remove the option.`,
    });
  }
});
