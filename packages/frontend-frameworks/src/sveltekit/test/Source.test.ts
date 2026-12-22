import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect, it } from "vitest";
import { run } from "../../core/test/helpers.ts";
import type { SourceContext } from "../../core/WorkerSource.ts";
import { makeSvelteKitSource } from "../source.ts";

/**
 * Copy the SvelteKit example into a scratch directory inside it, so the build
 * resolves the example's own `node_modules`.
 */
const example = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = yield* path.fromFileUrl(
    new URL("../../../../../examples/cloudflare-website-sveltekit/", import.meta.url),
  );
  const root = yield* fs.makeTempDirectoryScoped({ directory: source, prefix: ".sveltekit-test-" });
  for (const entry of ["src", "static", "package.json", "vite.config.ts"]) {
    yield* fs.copy(path.join(source, entry), path.join(root, entry));
  }
  return root;
});

const buildWorker = (rootDir: string, minify: boolean) =>
  makeSvelteKitSource({ minify, sourcemap: false }, { rootDir })
    .build({
      compatibility: { date: "2026-03-10", flags: ["nodejs_compat"] },
    } as SourceContext)
    .pipe(Effect.map(({ bundle }) => bundle?.files.map((file) => String(file.content)).join("\n")));

describe("makeSvelteKitSource", () => {
  it("forwards minify to the Worker build", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* example;
          expect(yield* buildWorker(root, false)).toContain("platform?.env?.GREETING");
          expect(yield* buildWorker(root, true)).not.toContain("platform?.env?.GREETING");
        }),
      ),
    );
  }, 120_000);
});
