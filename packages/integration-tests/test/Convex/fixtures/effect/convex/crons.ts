import * as Convex from "@alchemy.run/convex/Server";
import { Tick } from "../src/extras.ts";

export default Convex.crons({ tick: Convex.every("5 seconds", Tick) });
