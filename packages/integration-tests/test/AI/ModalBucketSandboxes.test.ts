import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import * as Layer from "effect/Layer";
import ModalBucketApi, { ModalBucketRefused } from "./fixtures/volume-sandboxes/ModalBucket.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIModalBucketSandboxes",
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    Modal.providers(),
    // The Worker acts with the deployer's Modal token, which works on every plan.
    Modal.DeployerHostIdentity,
  ),
  api: ModalBucketApi,
  // A bucket, mounted as each sandbox is created.
  lasting: true,
  refused: {
    pairing: "a bucket Modal mounts on sandboxes that are the program's own machine",
    program: ModalBucketRefused,
    message:
      "AI.LocalSandboxes cannot mount what only AIModal.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:modal", "provider:cloudflare"],
});
