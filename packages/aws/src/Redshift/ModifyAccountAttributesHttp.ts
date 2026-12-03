import * as redshift from "@distilled.cloud/aws/redshift";
import * as Layer from "effect/Layer";
import { makeRedshiftAccountHttpBinding } from "./BindingHttp.ts";
import { ModifyAccountAttributes } from "./ModifyAccountAttributes.ts";

export const ModifyAccountAttributesHttp = Layer.effect(
  ModifyAccountAttributes,
  makeRedshiftAccountHttpBinding({
    tag: "AWS.Redshift.ModifyAccountAttributes",
    operation: redshift.modifyAccountAttributes,
    actions: ["redshift:ModifyAccountAttributes"],
  }),
);
