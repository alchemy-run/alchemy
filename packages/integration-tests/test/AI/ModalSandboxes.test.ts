import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Modal from "@alchemy.run/modal";
import * as Layer from "effect/Layer";
import ModalApi, { ModalRefused } from "./fixtures/volume-sandboxes/Modal.ts";
import { hostedSuite } from "./workspaces/suite.ts";

hostedSuite({
  name: "AIModalSandboxes",
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    Modal.providers(),
    // The Worker acts with the deployer's Modal token, which works on every plan.
    Modal.DeployerHostIdentity,
  ),
  api: ModalApi,
  // A Volume, mounted as each sandbox is created.
  lasting: true,
  refused: {
    pairing: "a Modal Volume on sandboxes that are the program's own machine",
    program: ModalRefused,
    message:
      "AI.LocalSandboxes cannot mount what only AIModal.Sandboxes creates its sandboxes with",
  },
  tags: ["provider:modal", "provider:cloudflare"],
});
