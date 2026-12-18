import { create } from "nanocode-ts/cloudflare/sandbox";
import interpreter from "nanocode-ts/interpreter.wasm";
import psh from "nanocode-ts/psh.wasm";
import { denyNetwork } from "../internal/denyNetwork.ts";

const sandbox = create({
  psh,
  interpreter,
  fetch: denyNetwork,
});
export const SandboxRunner: ReturnType<typeof create>["SandboxRunner"] = sandbox.SandboxRunner;
export default sandbox.default;
