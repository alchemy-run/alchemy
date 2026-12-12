import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";
import { RevokeSsoTicket } from "./RevokeSsoTicket.ts";
import type { SelfServiceProfile } from "./SelfServiceProfile.ts";

/**
 * {@link RevokeSsoTicket} over the Management API (`POST /self-service-profiles/{profileId}/sso-ticket/{id}/revoke`), with
 * the host's own Machine to Machine application.
 */
export const RevokeSsoTicketHttp = Layer.effect(
  RevokeSsoTicket,
  makeOperationHttpBinding({
    tag: "Auth0.RevokeSsoTicket",
    operation: auth0.postRevoke,
    scopes: ["delete:sso_access_tickets"],
    inject: [{ field: "profileId", value: (profile: SelfServiceProfile) => profile.profileId }],
  }),
);
