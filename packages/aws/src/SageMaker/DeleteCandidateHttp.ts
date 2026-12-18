import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { makeLeaderboardHttpBinding } from "./BindingHttp.ts";
import { DeleteCandidate, type DeleteCandidateRequest } from "./DeleteCandidate.ts";

export const DeleteCandidateHttp = Layer.effect(
  DeleteCandidate,
  makeLeaderboardHttpBinding({
    tag: "AWS.SageMaker.DeleteCandidate",
    operation: sagemaker.deleteCandidate,
    actions: ["sagemaker:DeleteCandidate"],
    prepare: (request: DeleteCandidateRequest, arn) => ({ ...request, LeaderboardArn: arn }),
  }),
);
