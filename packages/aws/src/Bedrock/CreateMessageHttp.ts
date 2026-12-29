import * as Layer from "effect/Layer";
import { makeModelScopedHttpBinding } from "./BindingHttp.ts";
import { CreateMessage, CreateMessageError } from "./CreateMessage.ts";
import { postHostedApi } from "./HostedApiHttp.ts";

const TAG = "AWS.Bedrock.CreateMessage";

/** HTTP implementation of {@link CreateMessage}, on the `bedrock-runtime` endpoint. */
export const CreateMessageHttp = Layer.effect(
  CreateMessage,
  makeModelScopedHttpBinding({
    tag: TAG,
    operation: postHostedApi({
      tag: TAG,
      path: "/anthropic/v1/messages",
      headers: { "anthropic-version": "2023-06-01" },
      failed: (message) => new CreateMessageError({ message }),
    }),
    // Bedrock authorizes the call as InvokeModel, or as the second with `stream: true`.
    actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
  }),
);
