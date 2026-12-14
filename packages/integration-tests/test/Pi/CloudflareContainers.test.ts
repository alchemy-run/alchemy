import * as Cloudflare from "@alchemy.run/cloudflare";
import PiContainerApi from "./fixtures/workspaces/Cloudflare.ts";
import { workspaceSuite } from "./workspaceSuite.ts";

workspaceSuite({
  platform: "containers",
  providers: Cloudflare.providers(),
  api: PiContainerApi,
});
