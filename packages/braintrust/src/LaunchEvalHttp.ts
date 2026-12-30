import * as evalsApi from "@distilled.cloud/braintrust/evals";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeHttpBinding } from "./BraintrustBindings.ts";
import { LaunchEval, type LaunchEvalClient, type LaunchEvalRequest } from "./LaunchEval.ts";
import type { Project } from "./Project.ts";

/**
 * HTTP implementation of {@link LaunchEval}: Braintrust's REST API with the
 * host's own service token. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Cloudflare Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const project = yield* Braintrust.Project("Support", {});
 *   const launch = yield* Braintrust.LaunchEval(project);
 *   // ...
 * }).pipe(Effect.provide(Braintrust.LaunchEvalHttp))
 * ```
 *
 * @layer
 * @product Experiment
 * @provides Braintrust.LaunchEval
 */
export const LaunchEvalHttp = Layer.succeed(
  LaunchEval,
  makeHttpBinding({
    binding: "Braintrust.LaunchEval",
    id: (project: Project) => project.projectId,
    grants: [
      { objectType: "project", permission: "read" },
      { objectType: "project", permission: "create", restrictObjectType: "experiment" },
    ],
    client: (auth, id): LaunchEvalClient =>
      Object.assign(
        (request: LaunchEvalRequest) =>
          Effect.flatMap(id, (project_id) =>
            auth.authorize(evalsApi.createEval({ ...request, project_id })),
          ),
        {
          stream: (request: LaunchEvalRequest) =>
            id.pipe(
              Effect.map((project_id) =>
                auth.authorizeStream(evalsApi.createEval.stream({ ...request, project_id })),
              ),
              Stream.unwrap,
            ),
        },
      ),
  }),
);
