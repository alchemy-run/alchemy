// Fails when a resource type that a package of this repository declares has no entry in
// src/internal/ResourceType/ResourceTypes.generated.ts. Prints each such type on stdout.
// Run: pnpm resource-types:check
import { globSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { resourceTypes } from "../../src/internal/ResourceType/ResourceTypes.generated.ts";
import { declaredResourceTypes, isPackageSource, SourceFiles } from "./alchemySource.ts";

/**
 * Calls that are no declaration. `Renamed` in Command/Providers.ts gives old type names a no-op
 * provider, so state rows of those types can be deleted.
 */
const notDeclarations = new Set(["packages/alchemy/src/Command/Providers.ts: input.from"]);

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const paths = globSync("packages/*/src/**/*.ts", {
  cwd: repoRoot,
  // A resource's tests declare sample resources.
  exclude: ["**/node_modules/**", "**/*.test.ts"],
})
  .map((path) => path.split(sep).join("/"))
  .filter(isPackageSource);
const declared = declaredResourceTypes(
  new SourceFiles(new Map(paths.map((path) => [path, readFileSync(repoRoot + path, "utf8")]))),
);

const unresolved = declared.unresolved
  .map(({ path, text }) => `${path}: ${text}`)
  .filter((place) => !notDeclarations.has(place));
if (unresolved.length > 0) {
  throw new Error(`These resource types are not constant strings:\n${unresolved.join("\n")}`);
}

const missing = [...declared.tags]
  .filter(([type]) => !resourceTypes.has(type))
  .sort(([a], [b]) => (a < b ? -1 : 1));
for (const [type, path] of missing) console.log(`- ${type} (${path})`);
console.error(
  missing.length === 0
    ? `All ${declared.tags.size} resource types of this repository have an entry`
    : `${missing.length} of ${declared.tags.size} resource types of this repository have no entry. Add each to scripts/resource-types/resourceTypes.input.ts and run pnpm resource-types:generate`,
);
if (missing.length > 0) process.exitCode = 1;
