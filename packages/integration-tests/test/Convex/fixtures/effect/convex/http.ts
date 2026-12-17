import * as Convex from "@alchemy.run/convex/Server";
import { ApiLive } from "../src/api.live.ts";

export default Convex.http(ApiLive);
