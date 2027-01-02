import * as Layer from "effect/Layer";
import {
  CreateResponse,
  CreateResponseError,
  type OpenAIPublisherModel,
} from "./CreateResponse.ts";
import { makePublisherHttpBinding } from "./PublisherApiHttp.ts";

/**
 * HTTP implementation of {@link CreateResponse}.
 *
 * @layer
 * @provides GCP.AIPlatform.CreateResponse
 */
export const CreateResponseHttp = Layer.effect(
  CreateResponse,
  makePublisherHttpBinding<OpenAIPublisherModel, CreateResponseError>({
    tag: "GCP.AIPlatform.CreateResponse",
    publisher: "openai",
    write: (model, request) => ({ path: "v1/responses", body: { ...request, model } }),
    failed: (message) => new CreateResponseError({ message }),
  }),
);
