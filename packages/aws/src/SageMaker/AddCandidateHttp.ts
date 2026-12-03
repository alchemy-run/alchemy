import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { AddCandidate, type AddCandidateRequest } from "./AddCandidate.ts";
import { makeLeaderboardHttpBinding } from "./BindingHttp.ts";

export const AddCandidateHttp = Layer.effect(
  AddCandidate,
  makeLeaderboardHttpBinding({
    tag: "AWS.SageMaker.AddCandidate",
    operation: sagemaker.addCandidate,
    actions: ["sagemaker:AddCandidate"],
    prepare: (request: AddCandidateRequest, arn) => ({ ...request, LeaderboardArn: arn }),
  }),
);
