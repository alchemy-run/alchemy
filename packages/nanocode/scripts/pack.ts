import { cp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const stage = join(root, manifest.publishConfig.directory);
const source = await realpath(join(root, "node_modules/nanocode-ts"));
const target = join(stage, "node_modules/nanocode-ts");
const sdk = JSON.parse(await readFile(join(source, "package.json"), "utf8"));

// These are the distribution paths used by the SDK root, Node SQLite,
// the Cloudflare runner and the private session objects in this release.
if (!manifest.dependencies["nanocode-ts"].endsWith("/nanocode-ts-6c7052a.tgz"))
  throw new Error("Review the Nanocode SDK file list before updating the release");

const modules = new Set(["bash", "internal", "node", "cloudflare", "plans", "postgres", "client"]);
const assets = [
  "psh.wasm",
  "python.wasm",
  "python.data",
  "interpreter.wasm",
  "nanocode_resume.wasm",
  "nanocode_wasm.wasm",
  "nanocode_wasm_front.wasm",
  "nanocode_wasm_claude.wasm",
  "nanocode_wasm_codex.wasm",
];
const dist = join(source, "dist");
const files = new Set(assets.map((asset) => join(dist, asset)));
for (const file of await readdir(dist, { recursive: true })) {
  if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
  const [folder, child] = file.split(/[\\/]/);
  if (!child || modules.has(folder) || (folder === "vercel" && child.startsWith("Wasm.")))
    files.add(join(dist, file));
}

const dependencies = {
  "@cloudflare/containers": sdk.dependencies["@cloudflare/containers"],
  "sql.js": sdk.dependencies["sql.js"],
};

// pnpm pack skips symlinks. Stage a physical copy of the pinned SDK so
// consumers never need to fetch a transitive GitHub release dependency.
await rm(stage, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const file of [...manifest.files, "README.md"]) {
  await cp(join(root, file), join(stage, file), { recursive: true });
}
for (const file of ["LICENSE", "NOTICE"]) {
  await cp(join(root, "../..", file), join(stage, file));
}
for (const file of [...files, join(source, "LICENSE-APACHE"), join(source, "LICENSE-MIT")]) {
  await mkdir(dirname(join(target, relative(source, file))), { recursive: true });
  await cp(file, join(target, relative(source, file)));
}

// The bundled SDK is reachable only from this package's own modules, so it
// exports exactly what `src` imports, plus the assets the SDK imports by name.
const entries = new Set(assets.map((asset) => "./" + asset));
for (const file of await readdir(join(root, "src"), { recursive: true })) {
  if (!file.endsWith(".ts")) continue;
  const text = await readFile(join(root, "src", file), "utf8");
  // Imports and `resolve` calls, not a module declaration or a name inside another string.
  for (const [, path = ""] of text.matchAll(
    /(?:\bfrom\s+|\bimport\s*\(?\s*|[rR]esolve(?:Sync)?\(\s*)["']nanocode-ts(\/[^"']+)?["']/g,
  ))
    entries.add("." + path);
}
const exports = Object.fromEntries(
  [...entries].map((name) => {
    const entry = sdk.exports[name];
    if (
      !entry ||
      !Object.values<string>(typeof entry === "string" ? { entry } : entry).every((file) =>
        files.has(join(source, file)),
      )
    )
      throw new Error("Missing SDK export " + name);
    return [name, entry];
  }),
);
await writeFile(
  join(target, "package.json"),
  JSON.stringify(
    {
      name: sdk.name,
      version: sdk.version,
      private: sdk.private,
      license: sdk.license,
      type: sdk.type,
      sideEffects: sdk.sideEffects,
      exports,
      dependencies,
      peerDependencies: sdk.peerDependencies,
      peerDependenciesMeta: sdk.peerDependenciesMeta,
    },
    null,
    2,
  ),
);

manifest.imports["#entity-storage"].default = "./lib/internal/entityPostgres.js";
delete manifest.publishConfig.directory;
delete manifest.publishConfig.linkDirectory;
manifest.files.push("NOTICE");
manifest.bundleDependencies = ["nanocode-ts"];
manifest.dependencies = {
  ...manifest.dependencies,
  ...dependencies,
  "nanocode-ts": sdk.version,
};
await writeFile(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
