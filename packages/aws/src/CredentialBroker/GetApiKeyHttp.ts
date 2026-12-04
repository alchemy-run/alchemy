import * as credentialbroker from "@distilled.cloud/aws/credentialbroker";
import * as Layer from "effect/Layer";
import { makeCredentialProviderHttpBinding } from "./BindingHttp.ts";
import { GetApiKey } from "./GetApiKey.ts";
import { redact } from "./internal.ts";

export const GetApiKeyHttp = Layer.effect(
  GetApiKey,
  makeCredentialProviderHttpBinding({
    tag: "AWS.CredentialBroker.GetApiKey",
    operation: credentialbroker.getApiKey,
    actions: ["credentialbroker:GetApiKey"],
    map: (response) => ({ apiKey: redact(response.apiKey) }),
  }),
);
