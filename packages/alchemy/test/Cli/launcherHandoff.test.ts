import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { fakeInstall, inSandbox } from "../Util/fixtures/global/sandbox.ts";

const packageDir = fileURLToPath(new URL("../../", import.meta.url));

/**
 * A copy of alchemy's launcher at `dir`, as npm installs it: `bin/cli.js`,
 * `lib/Util/GlobalInstall.js` (built from source here) and a CLI entry that
 * reports it ran.
 */
const installLauncher = (dir: string, version: string) => {
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "lib", "Util"), { recursive: true });
  copyFileSync(join(packageDir, "bin", "cli.js"), join(dir, "bin", "cli.js"));
  writeFileSync(
    join(dir, "bin", "alchemy.js"),
    `console.log(JSON.stringify({ ran: "self", args: process.argv.slice(2) }));\n`,
  );
  writeFileSync(
    join(dir, "lib", "Util", "GlobalInstall.js"),
    new Bun.Transpiler({ loader: "ts" }).transformSync(
      readFileSync(join(packageDir, "src", "Util", "GlobalInstall.ts"), "utf8"),
    ),
  );
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "alchemy",
      version,
      type: "module",
      peerDependencies: { effect: "^4.0.0" },
    }),
  );
  return join(dir, "bin", "cli.js");
};

const launch = (cli: string, cwd: string) => {
  const result = spawnSync(process.execPath, [cli, "deploy", "--yes"], {
    cwd,
    env: process.env,
    encoding: "utf8",
    timeout: 30_000,
  });
  const line = result.stdout.trim().split("\n").at(-1) ?? "";
  return {
    status: result.status,
    stderr: result.stderr,
    ran: line.startsWith("{") ? (JSON.parse(line) as { ran: string; args: string[] }) : line,
  };
};

const sandboxed = { exclusive: true } as const;

describe("launcher handoff", { tags: ["unit", "local"] }, () => {
  it.live(
    "a global install runs the project's copy inside a project",
    () =>
      Effect.promise(() =>
        inSandbox(({ dir, npmCalls }) => {
          const shim = installLauncher(
            join(dir, "prefix", "lib", "node_modules", "alchemy"),
            "2.0.0",
          );
          const project = join(dir, "app");
          const local = join(project, "node_modules", "alchemy");
          fakeInstall(local, { version: "1.9.0" });
          mkdirSync(join(project, "src"));

          const { status, ran } = launch(shim, join(project, "src"));
          expect(status).toBe(0);
          expect(ran).toEqual({ ran: local, args: ["deploy", "--yes"] });
          expect(npmCalls()).toEqual([]);
        }),
      ),
    sandboxed,
  );

  it.live(
    "a global install sets up the coordinator outside a project, then runs it",
    () =>
      Effect.promise(() =>
        inSandbox(({ dir, home }) => {
          const shim = installLauncher(
            join(dir, "prefix", "lib", "node_modules", "alchemy"),
            "2.0.0",
          );
          const elsewhere = join(dir, "elsewhere");
          mkdirSync(elsewhere);

          const first = launch(shim, elsewhere);
          expect(first.status).toBe(0);
          expect(first.stderr).toContain(
            `setting up the global install in ${join(home, "global")}`,
          );
          expect(first.ran).toMatchObject({ ran: "coordinator", args: ["deploy", "--yes"] });
          const manifest = JSON.parse(readFileSync(join(home, "global", "package.json"), "utf8"));
          expect(manifest.dependencies).toMatchObject({ alchemy: "2.0.0", effect: "^4.0.0" });

          // Set up once.
          const second = launch(shim, elsewhere);
          expect(second.stderr).not.toContain("setting up");
          expect(second.ran).toMatchObject({ ran: "coordinator" });
        }),
      ),
    sandboxed,
  );

  it.live(
    "a project's own copy and a checkout of alchemy run themselves",
    () =>
      Effect.promise(() =>
        inSandbox(({ dir, npmCalls }) => {
          const project = join(dir, "app");
          const own = installLauncher(join(project, "node_modules", "alchemy"), "2.0.0");
          expect(launch(own, project).ran).toEqual({ ran: "self", args: ["deploy", "--yes"] });

          // A checkout never hands off, even inside another project.
          const checkout = installLauncher(join(dir, "src", "alchemy"), "2.0.0");
          expect(launch(checkout, project).ran).toEqual({ ran: "self", args: ["deploy", "--yes"] });
          const elsewhere = join(dir, "elsewhere");
          mkdirSync(elsewhere);
          expect(launch(checkout, elsewhere).ran).toEqual({
            ran: "self",
            args: ["deploy", "--yes"],
          });
          expect(npmCalls()).toEqual([]);
        }),
      ),
    sandboxed,
  );

  it.live(
    "a failed first setup exits with the reason",
    () =>
      Effect.promise(() =>
        inSandbox(({ dir }) => {
          const shim = installLauncher(
            join(dir, "prefix", "lib", "node_modules", "alchemy"),
            "2.0.0",
          );
          const elsewhere = join(dir, "elsewhere");
          mkdirSync(elsewhere);
          process.env.FAKE_NPM_FAIL = "1";

          const { status, stderr } = launch(shim, elsewhere);
          expect(status).toBe(1);
          expect(stderr).toContain("alchemy: could not install into");
        }),
      ),
    sandboxed,
  );
});
