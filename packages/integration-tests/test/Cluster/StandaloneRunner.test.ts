import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";

describe("Standalone Cluster runner", { tags: ["unit", "local"] }, () => {
  it("builds an object host from a public runner entrypoint", async () => {
    const entrypoint = fileURLToPath(new URL("./fixtures/standalone-runner.ts", import.meta.url));
    const child = Bun.spawn([process.execPath, entrypoint], {
      env: {
        ALCHEMY_STACK_NAME: "StandaloneRunnerTest",
        ALCHEMY_STAGE: "test",
      },
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.timeout(10_000),
    });
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout).toContain("Object host constructed");
  });
});
