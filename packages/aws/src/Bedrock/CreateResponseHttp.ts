import * as Layer from "effect/Layer";
import { partitionOf } from "../Partition.ts";
import { makeModelScopedHttpBinding } from "./BindingHttp.ts";
import { CreateResponse, CreateResponseError } from "./CreateResponse.ts";
import { postHostedApi } from "./HostedApiHttp.ts";

const TAG = "AWS.Bedrock.CreateResponse";

/** HTTP implementation of {@link CreateResponse}, on the `bedrock-runtime` endpoint. */
export const CreateResponseHttp = Layer.effect(
  CreateResponse,
  makeModelScopedHttpBinding({
    tag: TAG,
    operation: postHostedApi({
      tag: TAG,
      path: "/openai/v1/responses",
      failed: (message) => new CreateResponseError({ message }),
    }),
    // Bedrock authorizes the call as InvokeModel, or as the second with `stream: true`.
    actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
    // A response belongs to a project, and `bedrock-runtime` has only the
    // default one. Alone this lets the host call no model.
    statements: ({ region, accountId }) => [
      {
        Effect: "Allow",
        Action: ["bedrock:InvokeModel"],
        Resource: [`arn:${partitionOf(region)}:bedrock:${region}:${accountId}:project/default`],
      },
    ],
  }),
);
