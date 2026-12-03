import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { makeLeaderboardHttpBinding } from "./BindingHttp.ts";
import { ListCandidates, type ListCandidatesRequest } from "./ListCandidates.ts";

export const ListCandidatesHttp = Layer.effect(
  ListCandidates,
  makeLeaderboardHttpBinding({
    tag: "AWS.SageMaker.ListCandidates",
    operation: sagemaker.listCandidates,
    actions: ["sagemaker:ListCandidates"],
    prepare: (request: ListCandidatesRequest | undefined, arn) => ({
      ...request,
      LeaderboardArn: arn,
    }),
  }),
);
