import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ballast, version } from "./version.ts";

(globalThis as { pinned?: unknown }).pinned ??= new Array(50000000).fill(0);
console.error(`GENERATION pid=${process.pid} version=${version} ballast=${ballast.length}`);

export default Alchemy.Stack(
  "CliDevReloadMemory",
  { providers: Layer.empty, state: Alchemy.localState() },
  Effect.succeed({ version }),
);
