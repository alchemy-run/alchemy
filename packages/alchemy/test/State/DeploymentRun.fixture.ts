import type { DeploymentRun } from "@/State/DeploymentRun.ts";
import type { StateService } from "@/State/State.ts";

/** A record with every field, as a pull request deployed from CI writes it. */
export const pullRequestRun: DeploymentRun = {
  version: 1,
  recordedAt: "2030-01-02T03:04:05.000Z",
  stackFile: "apps/web/alchemy.run.ts",
  repository: {
    provider: "github",
    serverUrl: "https://github.com",
    id: "1001",
    ownerId: "2002",
    name: "acme/web",
  },
  commit: "1111111111111111111111111111111111111111",
  ref: "refs/pull/42/merge",
  change: {
    id: "42",
    url: "https://github.com/acme/web/pull/42",
    headRef: "refs/heads/feature",
    headCommit: "2222222222222222222222222222222222222222",
  },
  ci: {
    system: "github-actions",
    url: "https://github.com/acme/web/actions/runs/7001/attempts/2",
  },
};

/** The record methods of a store that must hold the record. */
export const runMethods = (state: StateService) => {
  const { getDeploymentRun, setDeploymentRun } = state;
  if (getDeploymentRun === undefined || setDeploymentRun === undefined) {
    throw new Error(`the ${state.id} store holds no deployment run`);
  }
  return { getDeploymentRun, setDeploymentRun };
};
