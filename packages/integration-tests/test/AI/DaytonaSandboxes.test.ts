import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import * as Layer from "effect/Layer";
import DaytonaApi, { DaytonaRefused } from "./fixtures/volume-sandboxes/Daytona.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIDaytonaSandboxes",
  providers: Layer.mergeAll(Cloudflare.providers(), Daytona.providers()),
  api: DaytonaApi,
  // A volume, mounted as each sandbox is created.
  lasting: true,
  refused: {
    pairing: "a Daytona volume on sandboxes that are the program's own machine",
    program: DaytonaRefused,
    message:
      "AI.LocalSandboxes cannot mount what only AIDaytona.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:daytona", "provider:cloudflare"],
});
