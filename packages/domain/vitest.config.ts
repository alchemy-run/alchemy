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
        "../formal-effect/src/Models/**",
        "../formal-effect/src/Library.ts",
        "../formal-effect/src/Interpreter.ts",
        "../formal-effect/src/Known.ts",
        "../formal-effect/src/Timeline.ts",
        "../formal-effect/src/Value.ts",
      ],
      reporter: ["text-summary"],
      // Every function and every branch: a branch the code cannot take says why with a v8 ignore hint.
      // CI runs the tests in parts and holds the gate where it merges their coverage.
      thresholds: process.env.PROVER_PART ? undefined : { functions: 100, branches: 100 },
    },
  },
});
