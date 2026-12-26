import * as ECS from "@distilled.cloud/aws/ecs";
import * as Layer from "effect/Layer";
import { makeEcsServiceHttpBinding } from "./BindingHttp.ts";
import { UpdateService } from "./UpdateService.ts";

export const UpdateServiceHttp = Layer.effect(
  UpdateService,
  makeEcsServiceHttpBinding({
    tag: "AWS.ECS.UpdateService",
    operation: ECS.updateService,
    actions: ["ecs:UpdateService"],
    // `ecs:UpdateService` authorizes against the service itself.
    resources: ["service"],
    inject: true,
  }),
);
