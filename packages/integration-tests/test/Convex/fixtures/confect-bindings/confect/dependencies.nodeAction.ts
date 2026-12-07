import { ConfectRuntime } from "@alchemy.run/convex/ConfectRuntime";
import * as Layer from "effect/Layer";
import { OutboxLive } from "./Outbox";

// Node actions get the outbox. Queries and mutations can't call other services.
export default OutboxLive.pipe(Layer.provideMerge(ConfectRuntime));
