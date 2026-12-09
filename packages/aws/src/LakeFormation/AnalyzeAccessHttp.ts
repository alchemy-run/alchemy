import * as lf from "@distilled.cloud/aws/lakeformation";
import * as Layer from "effect/Layer";
import { AnalyzeAccess } from "./AnalyzeAccess.ts";
import { makeLakeFormationHttpBinding } from "./BindingHttp.ts";

export const AnalyzeAccessHttp = Layer.effect(
  AnalyzeAccess,
  makeLakeFormationHttpBinding({
    capability: "AnalyzeAccess",
    // Lake Formation reads the analyzed database or table as the caller,
    // and refuses with "Insufficient Glue permissions" without the metadata
    // read (verified live). Which object that is depends on the request, so
    // both reads are granted with the action.
    iamActions: ["lakeformation:AnalyzeAccess", "glue:GetDatabase", "glue:GetTable"],
    operation: lf.analyzeAccess,
  }),
);
