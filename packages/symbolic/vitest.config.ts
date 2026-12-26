import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    // `pnpm test:coverage`: every model of the library, and the language and runtime it reads code with, is run by a test.
    coverage: {
      provider: "v8",
      include: [
        "src/Models/**",
        "src/Library.ts",
        "src/Interpreter.ts",
        "src/Known.ts",
        "src/Timeline.ts",
        "src/Value.ts",
      ],
      reporter: ["text-summary"],
      // Every function and every branch: a branch the code cannot take says why with a v8 ignore hint.
      // CI runs the tests in parts and holds the gate where it merges their coverage.
      thresholds: process.env.PROVER_PART ? undefined : { functions: 100, branches: 100 },
    },
  },
});
