import { App } from "./App.ts";
import { HashInNode } from "./hash.live.ts";

export { App };
export default App.make({ main: import.meta.url }, HashInNode);
