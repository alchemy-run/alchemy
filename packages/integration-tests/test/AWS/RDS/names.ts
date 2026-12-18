import { crc32c } from "alchemy/Util/crc32c";

/** RDS caps instance and cluster identifiers at 63 characters. */
const MAX_IDENTIFIER_LENGTH = 63;

/**
 * An RDS identifier for a test that must name its resource, unique to the
 * stage running it, so two people (or two worktrees) running the same case in
 * one account never contend for one resource. It is the same on every run.
 *
 * RDS allows letters, digits and single hyphens, and at most 63 characters for
 * an instance or cluster. A linked worktree's stage is long enough to overflow
 * that, so a longer identifier is cut short and ends in a hash of the whole.
 */
export const stageIdentifier = (stage: string, prefix: string) => {
  const full = `${prefix}-${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  if (full.length <= MAX_IDENTIFIER_LENGTH) return full;
  const hash = crc32c(full).toString(16).padStart(8, "0");
  const head = full.slice(0, MAX_IDENTIFIER_LENGTH - hash.length - 1).replace(/-+$/, "");
  return `${head}-${hash}`;
};
