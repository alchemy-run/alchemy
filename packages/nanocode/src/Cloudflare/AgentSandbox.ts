import { env } from "cloudflare:workers";
import { create, type Env } from "nanocode-ts/cloudflare/sandbox";
import interpreter from "nanocode-ts/interpreter.wasm";
import psh from "nanocode-ts/psh.wasm";
import { blobs, type BlobEnv } from "../internal/blobs.ts";
import { denyNetwork } from "../internal/denyNetwork.ts";

type Python = ReturnType<NonNullable<create.Options["python"]>>;
type Bindings = Env & BlobEnv & { PYTHON?: Python; SHELL: string };
const threshold = (env as Bindings).BLOB_THRESHOLD;
const sandbox = create<Bindings>({
  ...JSON.parse((env as Bindings).SHELL),
  blobs,
  externalThresholdBytes: threshold ? Number(threshold) : undefined,
  python: (bindings) => bindings.PYTHON,
  psh,
  interpreter,
  fetch: denyNetwork,
});
export const SandboxRunner: create.ReturnType<Bindings>["SandboxRunner"] = sandbox.SandboxRunner;
export default sandbox.default;
