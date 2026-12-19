import * as Convex from "@alchemy.run/convex";
import * as Layer from "effect/Layer";
import { Headlines } from "./headlines.ts";

export const TablesOnly = Convex.Server("TablesOnly", { functions: [], schema: [Headlines] });
export default Layer.empty.pipe(TablesOnly.register({ main: import.meta.url }));
