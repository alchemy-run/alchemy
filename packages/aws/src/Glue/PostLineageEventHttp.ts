import * as glue from "@distilled.cloud/aws/glue";
import * as Layer from "effect/Layer";
import { makeGlueAccountHttpBinding } from "./BindingHttp.ts";
import { PostLineageEvent } from "./PostLineageEvent.ts";

export const PostLineageEventHttp = Layer.effect(
  PostLineageEvent,
  makeGlueAccountHttpBinding({
    tag: "AWS.Glue.PostLineageEvent",
    operation: glue.postLineageEvent,
    actions: ["glue:PostLineageEvent"],
  }),
);
