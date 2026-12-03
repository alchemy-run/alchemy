import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueAccountHttpBinding } from "./BindingHttp.ts";
import { GetLineageNode } from "./GetLineageNode.ts";

export const GetLineageNodeHttp = Layer.effect(
  GetLineageNode,
  makeGlueAccountHttpBinding({
    tag: "AWS.Glue.GetLineageNode",
    operation: glue.getLineageNode,
    actions: ["glue:GetLineageNode"],
  }),
);
