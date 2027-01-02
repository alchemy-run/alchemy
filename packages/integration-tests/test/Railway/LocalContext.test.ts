import { gunzipSync } from "node:zlib";
import {
  resolveRailwayServiceSource,
  hashRailwayLocalContext,
  prepareRailwayLocalContext,
} from "@alchemy.run/railway/local-context";
import { expect, layer } from "@alchemy.run/test";
import { BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

// A pnpm workspace whose packages depend on each other: `a/node_modules/b`
// links to `b`, and `b/node_modules/a` back to `a`, a symlink cycle.
const makeWorkspace = Effect.fn(function* (ignore: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-railway-context-" });
  yield* fs.writeFileString(path.join(root, "Dockerfile"), "FROM scratch\nCOPY . /app\n");
  yield* fs.writeFileString(path.join(root, ".dockerignore"), ignore);
  for (const [name, dependency] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    const modules = path.join(root, "packages", name, "node_modules");
    yield* fs.makeDirectory(modules, { recursive: true });
    yield* fs.writeFileString(path.join(root, "packages", name, "index.js"), name);
    yield* fs.symlink(`../../${dependency}`, path.join(modules, dependency));
  }
  return { root, fs, path };
});

layer(BunServices.layer)("Railway local context", (test) => {
  test.effect(
    "external deployment requires an explicit opt-in and excludes every managed source",
    () =>
      Effect.gen(function* () {
        expect(yield* resolveRailwayServiceSource({ externalDeploy: true })).toEqual({
          mode: "external",
        });
        for (const props of [
          { main: "app.ts" },
          { context: "." },
          { image: "nginx" },
          { repo: "org/app" },
        ]) {
          const result = yield* Effect.result(
            resolveRailwayServiceSource({ ...props, externalDeploy: true }),
          );
          expect(Result.isFailure(result) && result.failure._tag).toBe(
            "Railway.ServiceSourceInvalid",
          );
        }
        const missing = yield* Effect.result(
          resolveRailwayServiceSource({ externalDeploy: false }),
        );
        expect(Result.isFailure(missing) && missing.failure._tag).toBe(
          "Railway.ServiceImageOrMainRequired",
        );
      }),
    { tags: ["unit", "provider:railway", "local"] },
  );

  test.effect(
    "prunes ignored node_modules without following symlink cycles",
    () =>
      Effect.gen(function* () {
        const { root, fs, path } = yield* makeWorkspace("**/node_modules\n");
        const reads: string[] = [];
        const guarded: FileSystem.FileSystem = {
          ...fs,
          readDirectory: (directory, options) => {
            reads.push(path.relative(root, directory));
            return fs.readDirectory(directory, options);
          },
          readDirectoryEntries: (directory) => {
            reads.push(path.relative(root, directory));
            return fs.readDirectoryEntries(directory);
          },
        };

        const hash = yield* hashRailwayLocalContext({ context: root }).pipe(
          Effect.provideService(FileSystem.FileSystem, guarded),
        );
        expect(hash).toMatch(/^[0-9a-f]{16}$/);
        expect(reads.filter((read) => read.includes("node_modules"))).toEqual([]);

        const prepared = yield* prepareRailwayLocalContext({ context: root });
        expect(prepared.codeHash).toBe(hash);
      }).pipe(Effect.scoped),
    { tags: ["unit", "provider:railway", "local"] },
  );

  test.effect(
    "uploads a directory whose contents are ignored as an empty directory",
    () =>
      Effect.gen(function* () {
        const { root, fs, path } = yield* makeWorkspace("**/node_modules\ncache/**\n");
        yield* fs.makeDirectory(path.join(root, "cache", "sub"), { recursive: true });
        yield* fs.writeFileString(path.join(root, "cache", "sub", "data"), "ignored");

        const prepared = yield* prepareRailwayLocalContext({ context: root });
        const tarball = yield* prepared.archive("svc");
        const tar = yield* Effect.sync(() => gunzipSync(tarball).toString("latin1"));
        expect(tar).toContain("cache/\0");
        expect(tar).not.toContain("cache/sub");
      }).pipe(Effect.scoped),
    { tags: ["unit", "provider:railway", "local"] },
  );

  test.effect(
    "gives the uploaded Dockerfile's cache mounts Railway's service prefix",
    () =>
      Effect.gen(function* () {
        const { root, fs, path } = yield* makeWorkspace("**/node_modules\n");
        yield* fs.writeFileString(
          path.join(root, "Dockerfile"),
          [
            "FROM rust:1",
            "RUN --mount=type=cache,target=/usr/local/cargo/registry \\",
            "    --mount=type=cache,id=target,dst=/app/target \\",
            "    --mount=type=cache,id=s/svc-kept,target=/kept \\",
            "    --mount=type=cache,target=/tight\\",
            "    --mount=type=secret,id=token \\",
            "    cargo build --release",
            'run --mount="type=cache,target=/root/.cache/pip" pip install -r requirements.txt',
            "RUN printf '%s\\n' '--mount=type=cache,target=/data' > /tmp/flag",
            'RUN --mount=type=cache,target="/root/.npm" \\',
            "    # a comment line inside the continuation",
            "    --mount=type=cache,target=/second \\  ",
            "    --mount=type=cache,target=/third \\",
            "",
            "    --mount=type=cache,target=/fourth \\",
            "    npm ci",
          ].join("\n"),
        );
        yield* fs.chmod(path.join(root, "Dockerfile"), 0o444);
        const hash = yield* hashRailwayLocalContext({ context: root });

        const prepared = yield* prepareRailwayLocalContext({ context: root });
        expect(prepared.codeHash).toBe(hash);
        yield* prepared.archive("other");
        const tar = yield* prepared
          .archive("svc")
          .pipe(Effect.map((tarball) => gunzipSync(tarball).toString("latin1")));
        expect(tar).toContain(
          "--mount=type=cache,target=/usr/local/cargo/registry,id=s/svc-/usr/local/cargo/registry",
        );
        expect(tar).toContain("--mount=type=cache,id=s/svc-target,dst=/app/target");
        expect(tar).toContain("--mount=type=cache,id=s/svc-kept,target=/kept");
        expect(tar).toContain("--mount=type=secret,id=token ");
        expect(tar).toContain("--mount=type=cache,target=/tight,id=s/svc-/tight\\\n");
        expect(tar).toContain(
          'run --mount="type=cache,target=/root/.cache/pip,id=s/svc-/root/.cache/pip" pip',
        );
        expect(tar).toContain("'--mount=type=cache,target=/data' > /tmp/flag");
        expect(tar).toContain('--mount="type=cache,target=/root/.npm,id=s/svc-/root/.npm"');
        expect(tar).toContain("--mount=type=cache,target=/second,id=s/svc-/second");
        expect(tar).toContain("--mount=type=cache,target=/third,id=s/svc-/third");
        expect(tar).toContain("--mount=type=cache,target=/fourth,id=s/svc-/fourth");
      }).pipe(Effect.scoped),
    { tags: ["unit", "provider:railway", "local"] },
  );

  test.effect(
    "rejects a symlink the upload would include",
    () =>
      Effect.gen(function* () {
        const { root } = yield* makeWorkspace("");
        const result = yield* Effect.result(hashRailwayLocalContext({ context: root }));
        expect(Result.isFailure(result) && result.failure._tag).toBe(
          "Railway.ServiceContextSymlinkUnsupported",
        );
      }).pipe(Effect.scoped),
    { tags: ["unit", "provider:railway", "local"] },
  );
});
