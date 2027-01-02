import * as path from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vitest";
import { runDevChild } from "../DevChild.ts";
import { makeProject, run } from "./helpers.ts";

afterEach(() => vi.unstubAllEnvs());

it.each(["node", "bun"] as const)(
  "starts %s dev in development mode under a production CLI",
  async (runtime) => {
    vi.stubEnv("NODE_ENV", "production");
    const root = await makeProject({
      "framework.ts": `
      import * as Effect from ${JSON.stringify(import.meta.resolve("effect/Effect"))};
      const mode = process.env.NODE_ENV;
      export const make = () => Effect.succeed({
        dev: () => Effect.succeed({ url: "http://localhost/" + mode }),
      });
    `,
    });
    const start = (env?: Record<string, string>) =>
      run(
        Effect.scoped(
          runDevChild({
            framework: "fixture",
            module: pathToFileURL(path.join(root, "framework.ts")).href,
            rootDir: root,
            makeOptions: {},
            devOptions: { root },
            runtime,
            env,
          }),
        ),
      );
    expect((await start()).url).toBe("http://localhost/development");
    expect((await start({ NODE_ENV: "test" })).url).toBe("http://localhost/test");
    expect(process.env.NODE_ENV).toBe("production");
  },
);
