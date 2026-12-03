import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { BatchGetOmniSloReport } from "./BatchGetOmniSloReport.ts";
import { makeOmniHttpBinding, sloIdentifier } from "./BindingHttp.ts";
import type { Slo } from "./Slo.ts";

export const BatchGetOmniSloReportHttp = Layer.effect(
  BatchGetOmniSloReport,
  makeOmniHttpBinding({
    tag: "AWS.CloudWatchOmni.BatchGetOmniSloReport",
    operation: omni.batchGetOmniSloReport,
    actions: ["cloudwatch:BatchGetOmniSloReport"],
    // The report is narrowed to the one bound SLO.
    inject: (slo: Slo) =>
      sloIdentifier(slo).pipe(
        Effect.map(Effect.map(({ spaceId, sloId }) => ({ spaceId, sloIds: [sloId] }))),
      ),
    resources: (slo: Slo) => [slo.sloArn],
  }),
);
