import * as NodeFsPromises from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vitest";
import { NODE_BUNDLE_CONDITIONS, NODE_SERVE_ENTRY_FILE_NAME } from "../../core/NodeServe.ts";
import { make } from "../Astro.ts";
import cloudflareTarget from "../cloudflare.ts";
import { SERVER_ENTRYPOINT, distilledNode, makeNodeTarget, target } from "../node.ts";
import type { AstroTarget } from "../Target.ts";

describe("makeNodeTarget", () => {
  it("declares the node platform, Node bundle conditions, and a finish pass", () => {
    const node = makeNodeTarget();
    expect(node.platform).toBe("node");
    expect(node.bundle?.conditions).toEqual([...NODE_BUNDLE_CONDITIONS]);
    expect(node.bundle?.external ?? []).not.toContain("cloudflare:");
    expect(node.bundle?.external ?? []).not.toContain("@aws-sdk/");
    expect(node.build).toBeTypeOf("function");
    expect(node.finish).toBeTypeOf("function");
    expect(node.integration).toBeTypeOf("function");
  });

  it("pins the node-server entrypoint (not the aws-lambda wrapper)", () => {
    expect(SERVER_ENTRYPOINT).toBe(
      "@alchemy.run/frontend-frameworks/astro/entrypoints/node-server",
    );
    expect(SERVER_ENTRYPOINT).not.toContain("aws-server");
  });

  it("rejects a user-declared adapter at astro:config:done", () => {
    const integration = distilledNode();
    const setup = integration.hooks["astro:config:setup"];
    expect(setup).toBeTypeOf("function");
    const done = integration.hooks["astro:config:done"];
    expect(done).toBeTypeOf("function");
    expect(() =>
      (done as (ctx: never) => void)({
        setAdapter: () => {},
        config: {
          adapter: { name: "@astrojs/node" },
          build: { serverEntry: "entry.mjs" },
        },
        buildOutput: "server",
      } as never),
    ).toThrow(/already provides the Node adapter/);
  });

  it("exposes the named `target` module export as the factory", () => {
    expect(target).toBe(makeNodeTarget);
  });
});

// alchemy#4784: a prerendered page that uses `astro:assets` makes Astro build
// its `astroImageService` environment into `<serverDir>/.prerender/image-service/`,
// which Astro deletes together with the rest of `.prerender/` once
// prerendering completes. The build must still collect its output.
//
// Each test builds a throwaway project so the versioned fixtures are never
// written to. The project lives under the package's `.cache/` so `astro`
// resolves from the package's own dependencies, and it links this package so
// the adapter's server entrypoint resolves.
const PACKAGE_ROOT = NodePath.resolve(import.meta.dirname, "../../..");
const SWATCH = NodePath.join(PACKAGE_ROOT, "fixtures/astro/src/assets/swatch.png");

const tempDirs: Array<string> = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await NodeFsPromises.rm(dir, { recursive: true, force: true });
  }
});

/**
 * `output: "server"` keeps one on-demand route so the build stays a server
 * build; `output: "static"` prerenders every route.
 */
const makePrerenderedImageProject = async (output: "server" | "static"): Promise<string> => {
  const tempRoot = NodePath.join(PACKAGE_ROOT, ".cache/astro-prerendered-image");
  await NodeFsPromises.mkdir(tempRoot, { recursive: true });
  // realpath: Vite resolves module ids to real paths.
  const root = await NodeFsPromises.realpath(
    await NodeFsPromises.mkdtemp(NodePath.join(tempRoot, "app-")),
  );
  tempDirs.push(root);
  await NodeFsPromises.mkdir(NodePath.join(root, "src/pages"), { recursive: true });
  await NodeFsPromises.mkdir(NodePath.join(root, "src/assets"), { recursive: true });
  await NodeFsPromises.mkdir(NodePath.join(root, "node_modules/@alchemy.run"), {
    recursive: true,
  });
  await NodeFsPromises.symlink(
    PACKAGE_ROOT,
    NodePath.join(root, "node_modules/@alchemy.run/frontend-frameworks"),
    "junction",
  );
  await NodeFsPromises.copyFile(SWATCH, NodePath.join(root, "src/assets/swatch.png"));
  await NodeFsPromises.writeFile(NodePath.join(root, "package.json"), '{"type":"module"}');
  await NodeFsPromises.writeFile(
    NodePath.join(root, "astro.config.mjs"),
    `import { defineConfig } from "astro/config";\nexport default defineConfig({ output: "${output}" });\n`,
  );
  if (output === "server") {
    await NodeFsPromises.writeFile(
      NodePath.join(root, "src/pages/index.astro"),
      "---\nexport const prerender = false;\n---\n<h1>Home</h1>\n",
    );
  }
  await NodeFsPromises.writeFile(
    NodePath.join(root, "src/pages/prerendered-image.astro"),
    `---
import { Image } from "astro:assets";
import swatch from "../assets/swatch.png";

export const prerender = true;
---

<Image id="swatch" src={swatch} alt="swatch" />
`,
  );
  return root;
};

const buildProject = async (root: string, buildTarget: AstroTarget) => {
  const framework = await Effect.runPromise(
    make({ root, target: buildTarget }).pipe(Effect.provide(NodeServices.layer)),
  );
  return await Effect.runPromise(
    framework.build({ root }).pipe(Effect.provide(NodeServices.layer)),
  );
};

const listFiles = async (directory: string): Promise<Array<string>> => {
  const entries = await NodeFsPromises.readdir(directory, { recursive: true });
  const files: Array<string> = [];
  for (const entry of entries) {
    const info = await NodeFsPromises.stat(NodePath.join(directory, entry));
    if (info.isFile()) files.push(entry.replaceAll("\\", "/"));
  }
  return files;
};

/** The prerendered page and the image Astro generated for it at build time. */
const expectPrerenderedImageOutput = async (clientDirectory: string) => {
  const files = await listFiles(clientDirectory);
  expect(files).toContain("prerendered-image/index.html");
  expect(files.some((file) => /^_astro\/swatch\..+\.(avif|gif|jpe?g|png|webp)$/.test(file))).toBe(
    true,
  );
  const html = await NodeFsPromises.readFile(
    NodePath.join(clientDirectory, "prerendered-image/index.html"),
    "utf-8",
  );
  expect(html).toMatch(/<img[^>]*id="swatch"/);
  // Astro removes its temporary prerender directory after prerendering.
  await expect(
    NodeFsPromises.stat(NodePath.join(clientDirectory, "../server/.prerender")),
  ).rejects.toThrow();
};

describe("prerendered astro:assets images (alchemy#4784)", () => {
  it('builds the Node target with output: "server"', async () => {
    const root = await makePrerenderedImageProject("server");
    const output = await buildProject(root, makeNodeTarget());
    expect(output.clientDirectory).toBe(NodePath.join(root, "dist/client"));
    await expectPrerenderedImageOutput(output.clientDirectory!);
    // The Node finishing pass ran and wrote the serve entry.
    expect(output.serverModules?.[0]?.name).toBe(`server/${NODE_SERVE_ENTRY_FILE_NAME}`);
    await expect(
      NodeFsPromises.stat(NodePath.join(root, "dist/server", NODE_SERVE_ENTRY_FILE_NAME)),
    ).resolves.toBeDefined();
  }, 60_000);

  it('builds the Node target with output: "static"', async () => {
    const root = await makePrerenderedImageProject("static");
    const output = await buildProject(root, makeNodeTarget());
    expect(output.clientDirectory).toBe(NodePath.join(root, "dist/client"));
    await expectPrerenderedImageOutput(output.clientDirectory!);
    // A fully static Node build is served from the client directory.
    expect(output.serverModules?.[0]?.name).toBe(NODE_SERVE_ENTRY_FILE_NAME);
    await expect(
      NodeFsPromises.stat(NodePath.join(root, "dist/client", NODE_SERVE_ENTRY_FILE_NAME)),
    ).resolves.toBeDefined();
  }, 60_000);

  it('builds the Cloudflare target with prerenderEnvironment: "node"', async () => {
    const root = await makePrerenderedImageProject("server");
    const output = await buildProject(
      root,
      cloudflareTarget({
        prerenderEnvironment: "node",
        sessions: false,
        worker: {
          compatibilityDate: "2026-03-10",
          compatibilityFlags: ["nodejs_compat"],
          worker: { name: "astro-prerendered-image-test", bindings: [] },
        },
      }),
    );
    expect(output.clientDirectory).toBe(NodePath.join(root, "dist/client"));
    await expectPrerenderedImageOutput(output.clientDirectory!);
    expect(output.serverModules?.some((module) => module.name === "server/entry.mjs")).toBe(true);
  }, 60_000);
});
