import * as Convex from "@alchemy.run/convex";
import { HashInDefault } from "./hash.default.ts";
import { HashInNode } from "./hash.live.ts";
import { Hash } from "./hash.ts";

const live = [HashInDefault, HashInNode] as const;

export const BothUsed = Convex.Server("BothUsed", { functions: [Hash] });
export default BothUsed.make({ main: import.meta.url }, live[0]);
