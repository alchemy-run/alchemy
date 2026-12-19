import * as Convex from "@alchemy.run/convex";
import { Headlines } from "./headlines.ts";

export const TablesOnly = Convex.Server("TablesOnly", { functions: [], schema: [Headlines] });
export default TablesOnly.make().pipe(TablesOnly.register({ main: import.meta.url }));
