import * as Archil from "@alchemy.run/archil";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Layer from "effect/Layer";
import ArchilApi, { ArchilRefused } from "./fixtures/volume-sandboxes/Archil.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIArchilSandboxes",
  providers: Layer.mergeAll(Cloudflare.providers(), Archil.providers()),
  api: ArchilApi,
  // A disk, mounted as each sandbox is created.
  lasting: true,
  refused: {
    pairing: "an Archil disk on sandboxes that are the program's own machine",
    program: ArchilRefused,
    message:
      "AI.LocalSandboxes cannot mount what only AIArchil.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:archil", "provider:cloudflare"],
});
