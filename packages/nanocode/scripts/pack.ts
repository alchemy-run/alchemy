import { cp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const stage = join(root, manifest.publishConfig.directory);
const source = await realpath(join(root, "node_modules/nanocode-ts"));
const target = join(stage, "node_modules/nanocode-ts");
const sdk = JSON.parse(await readFile(join(source, "package.json"), "utf8"));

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
for (const file of ["package.json", ...sdk.files]) {
  await cp(join(source, file), join(target, file), { recursive: true });
}
delete manifest.publishConfig.directory;
manifest.files.push("NOTICE");
manifest.bundleDependencies = ["nanocode-ts"];
manifest.dependencies = {
  ...manifest.dependencies,
  ...sdk.dependencies,
  "nanocode-ts": sdk.version,
};
await writeFile(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
