import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueSystemTableHttpBinding } from "./BindingHttp.ts";
import { UpdateSystemTable } from "./UpdateSystemTable.ts";

export const UpdateSystemTableHttp = Layer.effect(
  UpdateSystemTable,
  makeGlueSystemTableHttpBinding({
    tag: "AWS.Glue.UpdateSystemTable",
    operation: glue.updateSystemTable,
    actions: ["glue:UpdateSystemTable"],
  }),
);
