// The declarations and the Layer of the `effect` fixture, which has a
// hand-written `convex/` folder, served directly. Its Layer has a
// constructor that reads `Config`, a mutation that schedules an internal
// mutation, an action that runs other functions, and a typed failure.
import * as Convex from "@alchemy.run/convex/Server";
import { MessagesLive } from "../../../effect/src/messages.live.ts";
import {
  AddMessage,
  AddThenFail,
  GetMessage,
  ListMessages,
  MarkDelivered,
  Summarize,
  WhoAmI,
} from "../../../effect/src/messages.ts";

export { Messages as DeclaredMessages } from "../../../effect/src/messages.ts";

const here = { main: import.meta.url };
export const list = Convex.serve(ListMessages, here, MessagesLive);
export const get = Convex.serve(GetMessage, here, MessagesLive);
export const add = Convex.serve(AddMessage, here, MessagesLive);
export const addThenFail = Convex.serve(AddThenFail, here, MessagesLive);
export const markDelivered = Convex.serve(MarkDelivered, here, MessagesLive);
export const summarize = Convex.serve(Summarize, here, MessagesLive);
export const whoami = Convex.serve(WhoAmI, here, MessagesLive);

export const declaredFunctions = [
  list,
  get,
  add,
  addThenFail,
  markDelivered,
  summarize,
  whoami,
] as const;
