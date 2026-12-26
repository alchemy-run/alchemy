import * as auth0 from "@distilled.cloud/auth0";
import * as Layer from "effect/Layer";
import { ClearUserRiskAssessors } from "./ClearUserRiskAssessors.ts";
import { makeOperationHttpBinding } from "./internal/BindingHttp.ts";

/**
 * {@link ClearUserRiskAssessors} over the Management API (`POST /users/{id}/risk-assessments/clear`), with
 * the host's own Machine to Machine application.
 */
export const ClearUserRiskAssessorsHttp = Layer.effect(
  ClearUserRiskAssessors,
  makeOperationHttpBinding({
    tag: "Auth0.ClearUserRiskAssessors",
    operation: auth0.postClearAssessors,
    scopes: ["update:users"],
  }),
);
