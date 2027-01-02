import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { CreateSsoTicket } from "./CreateSsoTicket.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import type { SelfServiceProfile } from "./SelfServiceProfile.ts";

/**
 * {@link CreateSsoTicket} over the Management API (`POST /self-service-profiles/{id}/sso-ticket`), with
 * the host's own Machine to Machine application.
 */
export const CreateSsoTicketHttp = Layer.effect(
  CreateSsoTicket,
  makeOperationHttpBinding({
    tag: "Auth0.CreateSsoTicket",
    operation: auth0.postSsoTicket,
    scopes: ["create:sso_access_tickets"],
    inject: [{ field: "id", value: (profile: SelfServiceProfile) => profile.profileId }],
  }),
);
