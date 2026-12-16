import * as AIDaytona from "@alchemy.run/ai/Daytona";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { api, workspace } from "./workspace.ts";

export class PiDaytonaWorkspace extends Cloudflare.DurableObject<PiDaytonaWorkspace>()(
  "PiDaytonaWorkspace",
  workspace(AIDaytona.Sandboxes(Daytona.Image("PiDaytonaBase", { image: "node:22-bookworm" }))),
) {}

export default class PiDaytonaApi extends Cloudflare.Worker<PiDaytonaApi>()(
  "PiDaytonaApi",
  { main: import.meta.url },
  api(PiDaytonaWorkspace),
) {}
