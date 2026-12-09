import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Layer from "effect/Layer";
import { makeLeaderboardHttpBinding } from "./BindingHttp.ts";
import { GetLeaderboard } from "./GetLeaderboard.ts";

export const GetLeaderboardHttp = Layer.effect(
  GetLeaderboard,
  makeLeaderboardHttpBinding({
    tag: "AWS.SageMaker.GetLeaderboard",
    operation: sagemaker.getLeaderboard,
    actions: ["sagemaker:GetLeaderboard"],
    prepare: (_: void, arn) => ({ Arn: arn }),
  }),
);
