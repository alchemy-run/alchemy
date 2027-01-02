import * as Convex from "@alchemy.run/convex";
import PartLive, { Part } from "./Part.ts";

export const InComponent = Convex.Server("InComponent", { functions: [], components: [Part] });
export default InComponent.make({ main: import.meta.url }, PartLive);
