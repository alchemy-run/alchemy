import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { Scope } from "effect/Scope";
import type { Function as LambdaFunction } from "./Lambda/Function.ts";
import type { HandlerContext } from "./Lambda/InvocationDeadline.ts";

/**
 * What an event handler still needs from the program that registers it: its
 * own requirements, minus the services every host supplies to each event.
 *
 * Event sources return these, so a service the handler uses and nobody
 * provides is a type error where the handler is registered.
 *
 * Only Lambda supplies `HandlerContext`, and some event sources also run on
 * ECS and EC2. A handler that reads it needs a Lambda Function as its host,
 * which every Lambda Function satisfies and a Task doesn't.
 */
export type HandlerRequirements<Req> =
  | Exclude<Req, RuntimeContext | Scope | HandlerContext>
  | (HandlerContext extends Req ? LambdaFunction : never);
