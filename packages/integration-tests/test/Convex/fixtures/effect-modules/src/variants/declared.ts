// The declarations and the Layer of the `effect` fixture, which has a
// hand-written `convex/` folder, as one module class. Its Layer has a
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

export class DeclaredModule extends Convex.Module<DeclaredModule>()(
  {
    main: import.meta.url,
    functions: [
      ListMessages,
      GetMessage,
      AddMessage,
      AddThenFail,
      MarkDelivered,
      Summarize,
      WhoAmI,
    ],
  },
  MessagesLive,
) {}
