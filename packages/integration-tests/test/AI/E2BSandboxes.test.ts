import * as Cloudflare from "@alchemy.run/cloudflare";
import * as E2B from "@alchemy.run/e2b";
import * as Layer from "effect/Layer";
import E2BApi, { E2BRefused } from "./fixtures/volume-sandboxes/E2B.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIE2BSandboxes",
  providers: Layer.mergeAll(Cloudflare.providers(), E2B.providers()),
  api: E2BApi,
  // A volume, mounted as each sandbox is created.
  lasting: true,
  // E2B enables volumes per team: E2B_TEST_VOLUMES=1 runs the cases on one that has them.
  gated: !process.env.E2B_TEST_VOLUMES,
  refused: {
    pairing: "an E2B volume on sandboxes that are the program's own machine",
    program: E2BRefused,
    message: "AI.LocalSandboxes cannot mount what only AIE2B.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:e2b", "provider:cloudflare"],
});
