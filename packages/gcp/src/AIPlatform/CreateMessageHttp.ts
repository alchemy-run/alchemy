import * as Layer from "effect/Layer";
import {
  type AnthropicPublisherModel,
  CreateMessage,
  CreateMessageError,
} from "./CreateMessage.ts";
import { makePublisherHttpBinding } from "./PublisherApiHttp.ts";

/** The version of Anthropic's API Vertex AI takes, in the body and not as a header. */
const VERSION = "vertex-2023-10-16";

/**
 * HTTP implementation of {@link CreateMessage}.
 *
 * @layer
 * @provides GCP.AIPlatform.CreateMessage
 */
export const CreateMessageHttp = Layer.effect(
  CreateMessage,
  makePublisherHttpBinding<AnthropicPublisherModel, CreateMessageError>({
    tag: "GCP.AIPlatform.CreateMessage",
    publisher: "anthropic",
    write: (id, { model: _, ...message }) => ({
      path: `models/${id}:${message.stream === true ? "streamRawPredict" : "rawPredict"}`,
      body: { ...message, anthropic_version: VERSION },
    }),
    omit: "anthropic-version",
    failed: (message) => new CreateMessageError({ message }),
  }),
);
