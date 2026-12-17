import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueSystemTableHttpBinding } from "./BindingHttp.ts";
import { GetSystemTable } from "./GetSystemTable.ts";

export const GetSystemTableHttp = Layer.effect(
  GetSystemTable,
  makeGlueSystemTableHttpBinding({
    tag: "AWS.Glue.GetSystemTable",
    operation: glue.getSystemTable,
    actions: ["glue:GetSystemTable"],
  }),
);
