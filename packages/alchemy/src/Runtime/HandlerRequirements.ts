import type { Scope } from "effect/Scope";
import type { RuntimeContext } from "../RuntimeContext.ts";

/** Services every host supplies to each event it runs a handler for. */
export type HandlerServices = RuntimeContext | Scope;

/**
 * What an event handler still needs from the program that registers it: its
 * own requirements, minus the {@link HandlerServices} every host supplies.
 *
 * Event sources return these, so a service the handler uses and nobody
 * provides is a type error where the handler is registered.
 */
export type HandlerRequirements<Req> = Exclude<Req, HandlerServices>;
