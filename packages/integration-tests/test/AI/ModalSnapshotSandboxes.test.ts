import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import * as Layer from "effect/Layer";
import ModalSnapshotApi, {
  ModalSnapshotRefused,
} from "./fixtures/volume-sandboxes/ModalSnapshot.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIModalSnapshotSandboxes",
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    Modal.providers(),
    // The Worker acts with the deployer's Modal token, which works on every plan.
    Modal.DeployerHostIdentity,
  ),
  api: ModalSnapshotApi,
  // The disk, saved as an image when the sandbox is suspended.
  lasting: true,
  refused: {
    pairing: "snapshots of a Modal sandbox's disk on sandboxes that are the program's own machine",
    program: ModalSnapshotRefused,
    message: "AI.LocalSandboxes cannot use workspaces that only AIModal.Sandboxes keeps",
  },
  tags: ["provider:modal", "provider:cloudflare"],
});
