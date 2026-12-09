import { defineConfig, type OxfmtConfig } from "oxfmt";

export default defineConfig({
  semi: true,
  singleQuote: false,
  tabWidth: 2,
  useTabs: false,
  printWidth: 100,
  endOfLine: "lf",
  trailingComma: "all",
  ternaries: true,
  sortPackageJson: true,
  insertFinalNewline: true,
  embeddedLanguageFormatting: "auto",
  sortImports: {
    newlinesBetween: false,
  },
  ignorePatterns: [
    "dist/**",
    "submodules/**",
    "*.min.js",
    "**/lib/**",
    "**/mdx/**",
    "**/*.mdx",
    "**/*.md",
    "**/__snapshots__/**",
    "**/.svelte-kit/**",
    "**/routeTree.gen.ts",
    // Written by `confect codegen`, which a Convex.Functions push reruns.
    "**/confect/_generated/**",
    "packages/integration-tests/test/Convex/fixtures/confect*/convex/**",
    "examples/cloudflare-convex-worker/convex/**",
    "**/test-results/**",
    "examples/prisma-tanstack-start/src/prisma/contract.d.ts",
    "examples/prisma-tanstack-start/src/prisma/contract.json",
    "**/fixtures/chart/templates/**",
    // Written by the BuildKit oracle; regenerated, never edited.
    "packages/integration-tests/test/Docker/dockerfile-conformance/cases/**",
    "packages/integration-tests/test/Docker/dockerfile-conformance/cases.json",
    "packages/integration-tests/test/Docker/dockerfile-conformance/words/**",
  ],
} satisfies OxfmtConfig);
