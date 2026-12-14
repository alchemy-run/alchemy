import * as credentialbroker from "@distilled.cloud/aws/credentialbroker";
import * as Layer from "effect/Layer";
import { makeCredentialProviderHttpBinding } from "./BindingHttp.ts";
import { GetOAuthToken } from "./GetOAuthToken.ts";
import { redact } from "./internal.ts";

export const GetOAuthTokenHttp = Layer.effect(
  GetOAuthToken,
  makeCredentialProviderHttpBinding({
    tag: "AWS.CredentialBroker.GetOAuthToken",
    operation: credentialbroker.getOAuthToken,
    actions: ["credentialbroker:GetOAuthToken"],
    map: (response) => ({
      ...response,
      accessToken: response.accessToken === undefined ? undefined : redact(response.accessToken),
    }),
  }),
);
