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
export const list = Convex.serve(ListMessages, MessagesLive, here);
export const get = Convex.serve(GetMessage, MessagesLive, here);
export const add = Convex.serve(AddMessage, MessagesLive, here);
export const addThenFail = Convex.serve(AddThenFail, MessagesLive, here);
export const markDelivered = Convex.serve(MarkDelivered, MessagesLive, here);
export const summarize = Convex.serve(Summarize, MessagesLive, here);
export const whoami = Convex.serve(WhoAmI, MessagesLive, here);

export const declaredFunctions = [
  list,
  get,
  add,
  addThenFail,
  markDelivered,
  summarize,
  whoami,
] as const;
