// The implementations and the functions the stack can select. The declarations are in a file of their own.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AddMessage, ListMessages, Messages } from "./messages.ts";

const AddMessageLive = Layer.succeed(
  AddMessage,
  Effect.fn(function* ({ channel, body }) {
    return yield* Messages.insert({ channel, body });
  }),
);

const ListMessagesLive = Layer.succeed(
  ListMessages,
  Effect.fn(function* ({ channel }) {
    return yield* Messages.query((q) => q.withIndex("by_channel", (r) => r.eq("channel", channel)))
      .collect;
  }),
);

export const MessagesLive = Layer.mergeAll(AddMessageLive, ListMessagesLive);

const here = { main: import.meta.url };
export const add = Convex.serve(AddMessage, here, AddMessageLive);
export const list = Convex.serve(ListMessages, here, ListMessagesLive);

export const messageFunctions = [add, list] as const;
