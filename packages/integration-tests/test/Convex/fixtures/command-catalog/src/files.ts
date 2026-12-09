// The functions folder of the catalog, as text: a path below `convex/` and
// the text of each file. Nothing is written here. `Convex.Functions` gets the
// record as `files` and writes it to a folder that it owns.
//
// The catalog is a Convex component (`catalog/`), so its tables are apart
// from the app's. The app's own folder has only the definition that uses the
// component, and `probe.ts`: a component's functions have no public address,
// so the test calls them through these.
import { commands } from "./catalog.ts";

/** The path from a generated file to the folder of the app's `package.json`. */
const toRoot = (file: string) => "../".repeat(file.split("/").length + 4);

const grouped = () => {
  const groups = new Map<string, Array<{ name: string; fn: string; readOnly: boolean }>>();
  for (const [name, command] of Object.entries(commands)) {
    const [group = "", fn = ""] = name.split(".");
    groups.set(group, [...(groups.get(group) ?? []), { name, fn, readOnly: command.readOnly }]);
  }
  return groups;
};

export const files = (): Record<string, string> => {
  const host = (file: string) => `${toRoot(file)}src/host.ts`;
  const out: Record<string, string> = {
    "convex.config.ts": [
      `import { defineApp } from "convex/server";`,
      `import catalog from "./catalog/convex.config";`,
      ``,
      `const app = defineApp();`,
      `app.use(catalog);`,
      ``,
      `export default app;`,
      ``,
    ].join("\n"),
    "catalog/convex.config.ts": [
      `import { defineComponent } from "convex/server";`,
      ``,
      `export default defineComponent("catalog");`,
      ``,
    ].join("\n"),
    "catalog/schema.ts": `export { schema as default } from "${host("catalog/schema.ts")}";\n`,
  };
  const probe = [
    `import { componentsGeneric, mutationGeneric, queryGeneric } from "convex/server";`,
    `import { v } from "convex/values";`,
    ``,
    `const components = componentsGeneric();`,
    ``,
  ];
  for (const [group, entries] of grouped()) {
    const file = `catalog/${group}.ts`;
    out[file] = [
      `import { commandMutation, commandQuery } from "${host(file)}";`,
      ``,
      ...entries.map(
        ({ name, fn, readOnly }) =>
          `export const ${fn} = ${readOnly ? "commandQuery" : "commandMutation"}("${name}");`,
      ),
      ``,
    ].join("\n");
    for (const { fn, readOnly } of entries) {
      const [make, run] = readOnly
        ? ["queryGeneric", "runQuery"]
        : ["mutationGeneric", "runMutation"];
      probe.push(
        `export const ${group}_${fn} = ${make}({`,
        `  args: { args: v.any() },`,
        `  handler: (ctx, input) => ctx.${run}(components.catalog.${group}.${fn}, input),`,
        `});`,
        ``,
      );
    }
  }
  out["probe.ts"] = probe.join("\n");
  return out;
};
