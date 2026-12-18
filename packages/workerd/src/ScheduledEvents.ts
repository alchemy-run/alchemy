import { makeScheduledEvents } from "alchemy/Workers/Workerd/ScheduledEvents";
import { DurableObjectState } from "./DurableObjectState.ts";

export type { ScheduledEvent } from "alchemy/Workers/Workerd/ScheduledEvents";

/**
 * Events a Durable Object schedules for itself, over its one alarm:
 * `scheduleEvent` stores an event to run at a time, and
 * `processScheduledEvents`, called from the instance's `alarm` handler,
 * runs every event that is due and sets the alarm for the next.
 */
export const { scheduleEvent, cancelEvent, listEvents, processScheduledEvents } =
  makeScheduledEvents(DurableObjectState);
