import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";
import type * as ViteModule from "vite";
import { afterAll, describe, expect, it } from "vitest";
import { adapterVitePlugins } from "../UserConfig.ts";
import {
  generateWorkersStubModule,
  makeWorkersModulePlugin,
  restoreWorkersImports,
  workersRegistry,
} from "../WorkersModule.ts";

const tmp = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "sveltekit-workers-"));
afterAll(() => NodeFs.rmSync(tmp, { recursive: true, force: true }));

const resolveStub = (key: string): string => {
  const { plugin, stubId } = makeWorkersModulePlugin(key);
  expect(stubId()).toBeUndefined();
  (plugin.configResolved as (config: { cacheDir: string }) => void)({ cacheDir: tmp });
  const resolveId = plugin.resolveId as (source: string) => { id: string; external: boolean };
  const resolved = resolveId("cloudflare:workers");
  expect(resolved).toEqual({ id: stubId(), external: true });
  return resolved.id;
};

describe("cloudflare:workers stub", () => {
  it("reads env from the registry entry for its key", async () => {
    const id = resolveStub("stub-env");
    workersRegistry().set("stub-env", { env: { KV: "kv-binding" } });
    const workers = (await import(/* @vite-ignore */ id)) as {
      env: Record<string, unknown>;
      withEnv: <T>(env: Record<string, unknown>, fn: () => T) => T;
    };
    expect(workers.env["KV"]).toBe("kv-binding");
    expect("KV" in workers.env).toBe(true);
    expect(Object.keys(workers.env)).toEqual(["KV"]);
    expect(workers.withEnv({ KV: "scoped" }, () => workers.env["KV"])).toBe("scoped");
    workersRegistry().delete("stub-env");
  });

  it("throws outside dev, like upstream's prerender guard", async () => {
    const id = resolveStub("stub-unregistered");
    const workers = (await import(/* @vite-ignore */ id)) as { env: Record<string, unknown> };
    expect(() => workers.env["KV"]).toThrow(
      "Cannot access cloudflare:workers in a prerenderable route",
    );
  });

  it("removes its stub file", () => {
    const workers = makeWorkersModulePlugin("removed");
    (workers.plugin.configResolved as (config: { cacheDir: string }) => void)({ cacheDir: tmp });
    const file = NodePath.join(tmp, "alchemy-sveltekit", "cloudflare-workers-removed.js");
    expect(NodeFs.existsSync(file)).toBe(true);
    workers.remove();
    expect(NodeFs.existsSync(file)).toBe(false);
  });

  it("leaves other ids alone", () => {
    const { plugin } = makeWorkersModulePlugin("other");
    (plugin.configResolved as (config: { cacheDir: string }) => void)({ cacheDir: tmp });
    expect((plugin.resolveId as (source: string) => unknown)("cloudflare:sockets")).toBeUndefined();
  });

  it("writes the stub source under the Vite cache directory", () => {
    resolveStub("write");
    const file = NodePath.join(tmp, "alchemy-sveltekit", "cloudflare-workers-write.js");
    expect(NodeFs.readFileSync(file, "utf8")).toBe(generateWorkersStubModule("write"));
  });
});

describe("restoreWorkersImports", () => {
  it("points server output back at cloudflare:workers, keeping columns", () => {
    const stubId = pathToFileURL(NodePath.join(tmp, "cloudflare-workers-k.js")).href;
    const dir = NodePath.join(tmp, "server");
    NodeFs.mkdirSync(NodePath.join(dir, "chunks"), { recursive: true });
    const line = `import { env } from "${stubId}";`;
    NodeFs.writeFileSync(NodePath.join(dir, "chunks", "a.js"), `${line}\nimport('${stubId}');\n`);
    NodeFs.writeFileSync(NodePath.join(dir, "b.txt"), line);
    restoreWorkersImports(dir, stubId);
    const restored = NodeFs.readFileSync(NodePath.join(dir, "chunks", "a.js"), "utf8");
    expect(restored).not.toContain(stubId);
    expect(restored.split("\n")[0]).toHaveLength(line.length);
    expect(restored).toContain(`import { env } from "cloudflare:workers"`);
    expect(restored).toContain(`import('cloudflare:workers'`);
    expect(NodeFs.readFileSync(NodePath.join(dir, "b.txt"), "utf8")).toBe(line);
  });
});

describe("adapterVitePlugins", () => {
  const plugin = (name: string): ViteModule.Plugin => ({ name });

  it("reads both plugin shapes kit accepts", () => {
    expect(adapterVitePlugins({ name: "a", adapt: async () => {} })).toEqual([]);
    expect(
      adapterVitePlugins({ name: "a", adapt: async () => {}, vite: { plugins: [plugin("x")] } }),
    ).toEqual([plugin("x")]);
    expect(
      adapterVitePlugins({
        name: "a",
        adapt: async () => {},
        vite: { plugins: { pre: [plugin("x")], post: [plugin("y")] } },
      }),
    ).toEqual([plugin("x"), plugin("y")]);
  });
});
