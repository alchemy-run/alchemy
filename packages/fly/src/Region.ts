/**
 * A Fly.io region code. Editor completion lists Fly's six permanent regions
 * (`fra`, `iad`, `lhr`, `nrt`, `sin`, `sjc`); any other string is accepted so
 * existing stacks targeting closing regions still compile and new regions work
 * without an Alchemy release.
 *
 * Fly is consolidating 11 closing regions between January and March 2027:
 * `ams`, `arn`, `cdg`, `jnb` -> `fra`; `dfw`, `ewr`, `ord`, `yyz` -> `iad`;
 * `gru`, `lax` -> `sjc`; `syd` -> `sin`.
 * See [Regions](/fly/compute/regions) and
 * [Fly's 2027 region consolidation](https://fly.io/changelog/2027-region-consolidation).
 */
export type Region = "fra" | "iad" | "lhr" | "nrt" | "sin" | "sjc" | (string & {});

/** Normalize a `Region | Region[]` prop into a de-duplicated list. */
export const regionList = (
  region: Region | readonly Region[] | undefined,
  fallback: string,
): string[] => {
  const list = region === undefined ? [fallback] : [region].flat();
  const unique = [...new Set(list)];
  return unique.length === 0 ? [fallback] : unique;
};

/**
 * Region of replica `index` when `count` replicas run in each of
 * `regions`. Replicas are spread round-robin, so growing `count` keeps
 * every existing replica in its region.
 */
export const regionOfReplica = (regions: readonly string[], index: number) =>
  regions[index % regions.length]!;
