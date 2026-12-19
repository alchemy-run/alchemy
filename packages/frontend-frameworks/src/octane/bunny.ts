/**
 * `@alchemy.run/frontend-frameworks/octane/bunny` — the bunny.net Edge
 * Scripting deploy target for the Octane integration
 * (`Bunny.Website.Octane`).
 *
 * It reuses the Node target's build, then swaps the listening Node program
 * for an Edge Scripting middleware entry (`serve-bunny.mjs`, one bundled
 * module) that calls Octane's fetch `handler`. The pull zone serves the
 * client directory from its storage zone, so the entry carries no static
 * file server.
 *
 * Octane's `entry.js` reads its SSR template from `index.html` beside
 * itself when it loads. An Edge Script is one module with no files, so the
 * template is inlined into `entry.js` before the bundle is made.
 */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type { BuildOutput } from "../core/BuildOutput.ts";
import { makeBunnyTarget } from "../core/BunnyServe.ts";
import { DeployTargetError } from "../core/DeployTarget.ts";
import { inlineTemplate, TEMPLATE_FILE_NAME } from "./azure.ts";
import { makeNodeTarget, SERVER_ENTRY_FILE_NAME, type OctaneNodeTargetConfig } from "./node.ts";
import type { OctaneTarget } from "./Octane.ts";

const fail = (message: string, cause?: unknown) =>
  new DeployTargetError({ platform: "bunny", message, cause });

/** Inline the SSR template into `entry.js` on disk, where the bundle reads it. */
const inlineTemplateOnDisk = (output: BuildOutput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entry = output.serverModules?.find(
      (module) => path.basename(module.name) === SERVER_ENTRY_FILE_NAME,
    );
    if (output.distDirectory === undefined || entry === undefined) {
      return yield* fail(`The Octane build produced no server ${SERVER_ENTRY_FILE_NAME}`);
    }
    const entryPath = path.join(output.distDirectory, entry.name);
    const source = yield* fs.readFileString(entryPath);
    if (!source.includes(`./${TEMPLATE_FILE_NAME}`)) return output;
    const template = yield* fs.readFileString(
      path.join(path.dirname(entryPath), TEMPLATE_FILE_NAME),
    );
    const inlined = inlineTemplate(source, template);
    if (inlined === undefined) {
      return yield* fail(
        `Octane's ${SERVER_ENTRY_FILE_NAME} reads ${TEMPLATE_FILE_NAME} in a form this target does not recognize; the Edge Script would not find the file.`,
      );
    }
    yield* fs.writeFileString(entryPath, inlined);
    return output;
  }).pipe(
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(
        fail(`Failed to inline ${TEMPLATE_FILE_NAME} into ${SERVER_ENTRY_FILE_NAME}`, cause),
      ),
    ),
  );

/** Octane's production output as a bunny.net Edge Scripting middleware module. */
export const target = (config?: OctaneNodeTargetConfig): OctaneTarget => {
  const node = makeNodeTarget(config);
  return makeBunnyTarget(
    {
      ...node,
      build: (context) => node.build!(context).pipe(Effect.flatMap(inlineTemplateOnDisk)),
    },
    { immutableDirectory: "assets" },
  );
};
export default target;
