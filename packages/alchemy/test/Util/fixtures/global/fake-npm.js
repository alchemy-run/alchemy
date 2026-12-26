// A stand-in for `npm` in the global install's tests: `install` writes each
// dependency's package.json under node_modules (alchemy gets the fake
// coordinator as its launcher), `install --save-exact <specs>` adds specs
// first. FAKE_NPM_FAIL makes it fail like an unreachable registry;
// FAKE_NPM_LOG records each call.
import * as fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (process.env.FAKE_NPM_LOG)
  fs.appendFileSync(process.env.FAKE_NPM_LOG, `${JSON.stringify(args)}\n`);
if (process.env.FAKE_NPM_FAIL) {
  process.stderr.write("fake npm: the registry is unreachable\n");
  process.exit(1);
}
const prefix = args[args.indexOf("--prefix") + 1];
const manifestFile = path.join(prefix, "package.json");
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
const exact = args.indexOf("--save-exact");
if (exact !== -1) {
  for (const spec of args.slice(exact + 1, args.indexOf("--prefix"))) {
    const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
    const name = at === -1 ? spec : spec.slice(0, at);
    manifest.dependencies[name] = at === -1 ? "latest" : spec.slice(at + 1);
  }
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}
for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
  const dir = path.join(prefix, "node_modules", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version, type: "module" }),
  );
  if (name === "alchemy") {
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.copyFileSync(
      new URL("./fake-coordinator.js", import.meta.url),
      path.join(dir, "bin", "cli.js"),
    );
  }
}
