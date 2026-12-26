import { defineApp } from "convex/server";
import counter from "./counter/convex.config";

const app = defineApp();
app.use(counter);
// A second instance of the same definition.
app.use(counter, { name: "archive" });

export default app;
