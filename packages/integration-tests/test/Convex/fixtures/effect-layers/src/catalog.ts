// The entry module of an app as one catalog: every declaration, every table,
// and the Layer that implements the declarations. The module exports nothing
// else, so a frontend has no reason to import it.
import * as Layer from "effect/Layer";
import { MessagesLive } from "../../effect/src/messages.live.ts";
import {
  AddMessage,
  AddThenFail,
  GetMessage,
  ListMessages,
  MarkDelivered,
  Messages,
  Summarize,
  WhoAmI,
} from "../../effect/src/messages.ts";
import { CountMessages, StatsLive } from "./stats.ts";

export default {
  functions: [
    ListMessages,
    GetMessage,
    AddMessage,
    AddThenFail,
    MarkDelivered,
    Summarize,
    WhoAmI,
    CountMessages,
  ],
  tables: [Messages],
  layer: Layer.mergeAll(MessagesLive, StatsLive),
};
