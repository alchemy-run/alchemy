import * as efs from "@distilled.cloud/aws/efs";
import * as Layer from "effect/Layer";
import { makeEfsFileSystemHttpBinding } from "./BindingHttp.ts";
import { CreateMountSession } from "./CreateMountSession.ts";

export const CreateMountSessionHttp = Layer.effect(
  CreateMountSession,
  makeEfsFileSystemHttpBinding({
    tag: "AWS.EFS.CreateMountSession",
    operation: efs.createMountSession,
    actions: ["elasticfilesystem:CreateMountSession"],
  }),
);
