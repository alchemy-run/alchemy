import * as Convex from "@alchemy.run/convex";
import { Api, routes } from "./Diagnostics.ts";

export const HttpOnly = Convex.Server("HttpOnly", { functions: [], http: Api });
export default HttpOnly.make({ main: import.meta.url }, routes);
