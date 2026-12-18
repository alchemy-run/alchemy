import { createHash } from "node:crypto";
import { defaultStage } from "@alchemy.run/test/Alchemy";

/**
 * A UUID that names one test fixture for this run's stage (`test_$USER`,
 * per worktree), so two users, worktrees, or concurrently running files
 * never claim the same identifier, while every rerun reuses its own.
 * For identifiers Azure treats as globally unique, such as an Arc
 * machine's `vmId`.
 */
export const fixtureUuid = (label: string): string => {
  const hex = createHash("sha256").update(`${defaultStage()}/${label}`).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};
