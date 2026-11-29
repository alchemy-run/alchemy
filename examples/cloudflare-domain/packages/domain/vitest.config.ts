import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // `pnpm test:coverage`: every model of the prover, and the language and runtime it reads code with, is run by a test.
    coverage: {
      provider: "v8",
      allowExternal: true,
      include: [
        "**/packages/domain/src/Prove/internal/Models/**",
        "**/packages/domain/src/Prove/internal/Library.ts",
        "**/packages/domain/src/Prove/internal/Interpreter.ts",
        "**/packages/domain/src/Prove/internal/Known.ts",
        "**/packages/domain/src/Prove/internal/Timeline.ts",
        "**/packages/domain/src/Prove/internal/Value.ts",
      ],
      reporter: ["text-summary"],
      // Every function and every branch: a branch the code cannot take says why with a v8 ignore hint.
      // CI runs the tests in parts and holds the gate where it merges their coverage.
      thresholds: process.env.PROVER_PART ? undefined : { functions: 100, branches: 100 },
    },
  },
});
