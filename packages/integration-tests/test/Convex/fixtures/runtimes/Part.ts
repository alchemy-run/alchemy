import * as Convex from "@alchemy.run/convex";
import { HashInNode } from "./hash.live.ts";
import { Hash } from "./hash.ts";

export const Part = Convex.Component("part", { functions: [Hash] });
export default Part.make({ main: import.meta.url }, HashInNode);
