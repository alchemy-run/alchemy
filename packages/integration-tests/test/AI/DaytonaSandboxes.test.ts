import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as Layer from "effect/Layer";
import DaytonaApi, {
  DaytonaPauseVolumeRefused,
  DaytonaRefused,
  DaytonaSnapshotVolumeRefused,
} from "./fixtures/volume-sandboxes/Daytona.ts";
import { refuses } from "./workspaces/conformance.ts";
import { hostedSuite } from "./workspaces/suite.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), Daytona.providers());

hostedSuite({
  name: "AIDaytonaSandboxes",
  providers,
  api: DaytonaApi,
  // A volume, mounted per sandbox via subpath as each sandbox is created.
  lasting: true,
  refused: {
    pairing: "a Daytona volume on sandboxes that are the program's own machine",
    program: DaytonaRefused,
    message:
      "AI.LocalSandboxes cannot mount what only AIDaytona.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:daytona", "provider:cloudflare"],
});

const { test } = Test.make({ providers });
const tags = ["provider:daytona", "provider:cloudflare", "live"];
const pauseRefusedStack = Core.scratchStack({ providers }, "AIDaytonaPauseVolumeRefused");
const snapshotRefusedStack = Core.scratchStack({ providers }, "AIDaytonaSnapshotVolumeRefused");

describe.skipIf(!!process.env.FAST).sequential("AIDaytonaSandboxesRefusals", { tags }, () => {
  refuses({
    test,
    pairing: 'AIDaytona.Sandboxes with suspend: "pause" and a Daytona volume',
    deploy: pauseRefusedStack.deploy(DaytonaPauseVolumeRefused),
    message: 'AIDaytona.Sandboxes with suspend: "pause" cannot use AIDaytona.VolumeWorkspaces',
    tags,
    timeout: 120_000,
  });

  refuses({
    test,
    pairing: "AIDaytona.Sandboxes booting from a Daytona.Snapshot with a Daytona volume",
    deploy: snapshotRefusedStack.deploy(DaytonaSnapshotVolumeRefused),
    message:
      "AIDaytona.Sandboxes booting from a Daytona.Snapshot cannot use AIDaytona.VolumeWorkspaces",
    tags,
    timeout: 120_000,
  });
});
