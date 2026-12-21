import * as Braintrust from "@alchemy.run/braintrust";
import * as Effect from "effect/Effect";

export const GrantsProject = Braintrust.Project("GrantsProject", {});

export const GrantsDataset = Effect.gen(function* () {
  const project = yield* GrantsProject;
  return yield* Braintrust.Dataset("GrantsDataset", { projectId: project.projectId });
});
