// The entry module of an app with two modules: `messages` and `stats/channels`.
import * as Layer from "effect/Layer";
import { MessagesLive } from "../../effect/src/messages.live.ts";
import { StatsLive } from "./stats.ts";

export * from "../../effect/src/messages.ts";
export { CountMessages } from "./stats.ts";

export default Layer.mergeAll(MessagesLive, StatsLive);
