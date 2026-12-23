import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { FunctionInvocationServices } from "./Lambda/Function.ts";

/**
 * What an event handler still needs from the program that registers it: its
 * own requirements, minus the services the host supplies to every event.
 *
 * Event sources return these, so a service the handler uses and nobody
 * provides is a type error where the handler is registered.
 */
export type HandlerRequirements<Req> = Exclude<Req, RuntimeContext | FunctionInvocationServices>;
