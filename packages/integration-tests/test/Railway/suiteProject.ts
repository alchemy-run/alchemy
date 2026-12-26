import { Project } from "@alchemy.run/railway/Project";
import { Environment } from "@alchemy.run/railway/ProjectEnvironment";
import type { providers } from "@alchemy.run/railway/Providers";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { partitionCreateGate, projectCreateGate, railwayApi } from "./limit.ts";
import { suiteProject } from "./suiteProjectRef.ts";

export { SUITE_PROJECT_NAME, suitePartition, suiteProject } from "./suiteProjectRef.ts";

export type RailwayProviders = ReturnType<typeof providers>;

/**
 * File-scoped empty environment on {@link suiteProject}. Registers `beforeAll`
 * deploy (gated by `partitionCreateGate`, without holding `railwayApi` permits)
 * and `afterAll` destroy hooks on the current suite.
 */
export const filePartition = (railwayProviders: RailwayProviders, stackName: string) => {
  const hookApi = Test.make({ providers: railwayProviders });
  const stack = Alchemy.Stack(
    stackName,
    { providers: railwayProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const project = yield* suiteProject;
      const environment = yield* Environment("Partition", { project });
      return {
        projectId: project.projectId,
        environmentId: environment.environmentId,
      };
    }),
  );
  const partition = hookApi.beforeAll(hookApi.deploy(stack), {
    timeout: 120_000,
    exclusive: partitionCreateGate,
  });
  hookApi.afterAll.skipIf(!!process.env.NO_DESTROY)(hookApi.destroy(stack), {
    timeout: 120_000,
    exclusive: railwayApi,
  });
  const sharedPartition = Effect.gen(function* () {
    const project = yield* suiteProject;
    const environment = yield* partition;
    return { project, environment };
  });
  return { stack, partition, sharedPartition };
};

/**
 * File-scoped dedicated Railway Project using its default `production`
 * environment (avoids `environmentCreate`). Registers `beforeAll` deploy
 * (gated by `projectCreateGate`, without holding `railwayApi` permits) and
 * `afterAll` destroy hooks on the current suite.
 */
export const fileProject = (railwayProviders: RailwayProviders, stackName: string) => {
  const hookApi = Test.make({ providers: railwayProviders });
  const stack = Alchemy.Stack(
    stackName,
    { providers: railwayProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const project = yield* Project("Site", {});
      return {
        projectId: project.projectId,
        name: project.name,
        workspaceId: project.workspaceId,
        environmentId: project.environmentId,
        url: project.url,
      };
    }),
  );
  const project = hookApi.beforeAll(hookApi.deploy(stack), {
    timeout: 120_000,
    exclusive: projectCreateGate,
  });
  hookApi.afterAll.skipIf(!!process.env.NO_DESTROY)(hookApi.destroy(stack), {
    timeout: 120_000,
    exclusive: railwayApi,
  });
  const sharedPartition = Effect.map(project, (attrs) => ({
    // ServiceProps and FrameworkSiteProps require Resource<"Railway.Project">,
    // while hookApi.deploy() resolves Project outputs to Project["Attributes"].
    project: attrs as unknown as Project,
    environment: { projectId: attrs.projectId, environmentId: attrs.environmentId },
  }));
  return { stack, project, sharedPartition };
};
