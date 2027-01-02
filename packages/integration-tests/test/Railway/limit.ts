import type { Limit } from "@alchemy.run/test";

/**
 * Every live Railway test and deploy hook holds one permit, across all files,
 * so the suite caps concurrent cases driving Railway's GraphQL API at a
 * live-proven ceiling (`0` HTTP 429s). Tests queue for a permit without it
 * counting against their timeouts.
 */
export const railwayApi: Limit = {
  label: "railway-api",
  permits: Number(process.env.ALCHEMY_TEST_RAILWAY_PERMITS ?? 8),
};

/**
 * Serializes file-scoped `filePartition` `beforeAll` deploys (`environmentCreate`
 * 1/30s workspace bucket) without holding a `railwayApi` test permit while sleeping.
 */
export const partitionCreateGate: Limit = {
  label: "railway-partition-create",
  permits: 1,
};

/**
 * Serializes file-scoped `fileProject` `beforeAll` deploys (`projectCreate`
 * 1/30s workspace bucket) independently of `partitionCreateGate` and `railwayApi`.
 */
export const projectCreateGate: Limit = {
  label: "railway-project-create",
  permits: 1,
};
