import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { GetGuardianEnrollment } from "./GetGuardianEnrollment.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link GetGuardianEnrollment} over the Management API (`GET /guardian/enrollments/{id}`), with
 * the host's own Machine to Machine application.
 */
export const GetGuardianEnrollmentHttp = Layer.effect(
  GetGuardianEnrollment,
  makeOperationHttpBinding({
    tag: "Auth0.GetGuardianEnrollment",
    operation: auth0.getEnrollmentsById,
    scopes: ["read:guardian_enrollments"],
  }),
);
