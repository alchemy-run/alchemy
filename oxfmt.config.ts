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
    // oxfmt 0.83 formats Astro natively and breaks inline elements across
    // lines, which renders the added whitespace. Astro was never formatted.
    "**/*.astro",
    "**/__snapshots__/**",
    "**/.svelte-kit/**",
    "**/routeTree.gen.ts",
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
