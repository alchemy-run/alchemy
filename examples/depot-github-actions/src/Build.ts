import * as Depot from "@alchemy.run/depot";
import * as GitHub from "@alchemy.run/github";
import * as Effect from "effect/Effect";

export const Build = (owner: string, repository: string, variableName = "DEPOT_PROJECT_ID") =>
  Effect.gen(function* () {
    const project = yield* Depot.Build.Project("Images", {});
    yield* Depot.Build.TrustPolicy("GitHub", {
      projectId: project.projectId,
      source: { provider: "github", owner, repository },
    });
    yield* GitHub.Variable("ProjectId", {
      owner,
      repository,
      name: variableName,
      value: project.projectId,
      requireAdoption: true,
    });
    return { projectId: project.projectId };
  });
