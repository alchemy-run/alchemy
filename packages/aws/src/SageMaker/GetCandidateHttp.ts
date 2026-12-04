import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { makeLeaderboardHttpBinding } from "./BindingHttp.ts";
import { GetCandidate, type GetCandidateRequest } from "./GetCandidate.ts";

export const GetCandidateHttp = Layer.effect(
  GetCandidate,
  makeLeaderboardHttpBinding({
    tag: "AWS.SageMaker.GetCandidate",
    operation: sagemaker.getCandidate,
    actions: ["sagemaker:GetCandidate"],
    prepare: (request: GetCandidateRequest, arn) => ({ ...request, LeaderboardArn: arn }),
  }),
);
