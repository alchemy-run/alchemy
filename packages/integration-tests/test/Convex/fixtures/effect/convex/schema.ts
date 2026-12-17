import * as Convex from "@alchemy.run/convex/Server";
import { Notes } from "../src/extras.ts";
import { Messages } from "../src/messages.ts";

export default Convex.schema(Messages, Notes);
