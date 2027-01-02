import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Archive, Copy } from "./archive.ts";
import VaultLive from "./Vault.ts";

export { Archive };

const Alternate = Layer.succeed(Copy, ({ headline }) => Effect.succeed(`Alternate: ${headline}`));
export default Archive.make({ main: import.meta.url }, Layer.mergeAll(Alternate, VaultLive));
