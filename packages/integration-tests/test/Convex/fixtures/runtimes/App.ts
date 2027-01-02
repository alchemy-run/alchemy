import * as Convex from "@alchemy.run/convex";
import { HashInDefault } from "./hash.default.ts";
import { Hash } from "./hash.ts";

export const App = Convex.Server("App", { functions: [Hash] });
export default App.make({ main: import.meta.url }, HashInDefault);
