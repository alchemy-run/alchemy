import * as path from "node:path";
import { describe, expect, it } from "vitest";
import type { BuildOutput, OutputFile } from "../../core/index.ts";
import { makeProject, run } from "../../core/test/helpers.ts";
import { makeAwsTarget } from "../aws.ts";
import { makeCloudflareTarget } from "../cloudflare.ts";
import { makeNodeTarget } from "../node.ts";
import type { SvelteKitTarget } from "../SvelteKit.ts";

/** What kit's server build leaves on disk: a module and the map it links. */
const ORIGINAL = `export const handler = (): Response => {
  throw new Error("boom from the route");
};
`;
const kitServerOutput = {
  ".svelte-kit/output/server/app.js": [
    "const handler = () => {",
    '  throw new Error("boom from the route");',
    "};",
    "export { handler };",
    "//# sourceMappingURL=app.js.map",
    "",
  ].join("\n"),
  ".svelte-kit/output/server/app.js.map": JSON.stringify({
    version: 3,
    file: "app.js",
    sources: ["../../../src/routes/+page.server.ts"],
    sourcesContent: [ORIGINAL],
    names: [],
    mappings: "AAAO,MAAM;EACX,MAAM,IAAI",
  }),
  "src/routes/+page.server.ts": ORIGINAL,
  ".svelte-kit/client/index.html": "<html></html>",
};

const finish = async (
  target: SvelteKitTarget,
  entry: string,
): Promise<{ root: string; modules: ReadonlyArray<OutputFile> }> => {
  const root = await makeProject({ ...kitServerOutput, "entry.js": entry });
  const output: BuildOutput = {
    distDirectory: path.join(root, "dist"),
    clientDirectory: path.join(root, ".svelte-kit/client"),
    serverModules: undefined,
    externalWorkspaces: new Set(),
  };
  const finished = await run(target.finish!(output, { root, entry: path.join(root, "entry.js") }));
  return { root, modules: finished.serverModules ?? [] };
};

const text = (modules: ReadonlyArray<OutputFile>, suffix: string) => {
  const module = modules.find((file) => file.name.endsWith(suffix));
  expect(module, `a server module ending in ${suffix}`).toBeDefined();
  return String(module!.content);
};

const cloudflareEntry = `import { handler } from "./.svelte-kit/output/server/app.js";
export default { fetch: handler };
`;
const nodeEntry = `export { handler } from "./.svelte-kit/output/server/app.js";
`;

describe("SvelteKit server source maps", () => {
  it("Cloudflare: writes hidden maps chained to the route source", async () => {
    const { modules } = await finish(
      makeCloudflareTarget({ sourcemap: "hidden" }),
      cloudflareEntry,
    );
    expect(text(modules, "server/index.js")).not.toContain("sourceMappingURL");
    const map = JSON.parse(text(modules, "server/index.js.map"));
    expect(map.sources.some((s: string) => s.endsWith("src/routes/+page.server.ts"))).toBe(true);
    expect(map.sourcesContent).toContain(ORIGINAL);
    expect(map.sources.some((s: string) => s.includes(".svelte-kit"))).toBe(false);
  });

  it("Cloudflare: writes no maps by default", async () => {
    const { modules } = await finish(makeCloudflareTarget(), cloudflareEntry);
    expect(modules.some((file) => file.name.endsWith(".map"))).toBe(false);
  });

  it("Node: true links the chained map from the bundle", async () => {
    const { modules } = await finish(makeNodeTarget({ sourcemap: true }), nodeEntry);
    expect(text(modules, "server/index.mjs")).toContain("//# sourceMappingURL=index.mjs.map");
    const map = JSON.parse(text(modules, "server/index.mjs.map"));
    expect(map.sources.some((s: string) => s.endsWith("src/routes/+page.server.ts"))).toBe(true);
  });

  it("AWS Lambda: writes hidden maps chained to the route source", async () => {
    const { modules } = await finish(makeAwsTarget({ sourcemap: "hidden" }), nodeEntry);
    expect(text(modules, "server/index.mjs")).not.toContain("sourceMappingURL");
    const map = JSON.parse(text(modules, "server/index.mjs.map"));
    expect(map.sources.some((s: string) => s.endsWith("src/routes/+page.server.ts"))).toBe(true);
  });

  it("Node and AWS Lambda: write no maps by default", async () => {
    for (const target of [makeNodeTarget(), makeAwsTarget()]) {
      const { modules } = await finish(target, nodeEntry);
      expect(modules.some((file) => file.name.endsWith(".map"))).toBe(false);
    }
  });
});
