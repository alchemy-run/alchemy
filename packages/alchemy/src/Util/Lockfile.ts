/**
 * The lockfiles alchemy recognizes. When a directory holds several, the first
 * one listed wins: Nub reads its own `nub.lock` over any lockfile beside it.
 */
export const lockfileNames = [
  "nub.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
] as const;
