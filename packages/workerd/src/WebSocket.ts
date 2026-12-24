import { acceptWebSocketPair } from "alchemy/Workers/Workerd/WebSocket";
import * as Effect from "effect/Effect";
import { DurableObjectState } from "./DurableObjectState.ts";

export {
  fromWebSocket,
  WebSocketAttachmentError,
  type RawWebSocket,
  type WebSocket,
} from "alchemy/Workers/Workerd/WebSocket";

export interface UpgradeOptions {
  /** Tags the socket is found again by, with `state.getWebSockets(tag)`. */
  readonly tags?: ReadonlyArray<string>;
}

/**
 * Accept the current request as a hibernatable WebSocket, in a Durable
 * Object's `fetch`. The instance holds the socket while it is evicted from
 * memory, and its `webSocketMessage` handler wakes it for each message.
 *
 * A socket stays with the node that holds its instance: when that node
 * stops and another takes the instance over, the socket closes and the
 * client connects again.
 *
 * @example
 * ```typescript
 * fetch: Effect.gen(function* () {
 *   const [response, socket] = yield* Workerd.upgrade({ tags: ["lobby"] });
 *   yield* socket.send("welcome");
 *   return response;
 * }),
 * ```
 */
export const upgrade = Effect.fn(function* (options?: UpgradeOptions) {
  return yield* acceptWebSocketPair(yield* DurableObjectState, options?.tags);
});
