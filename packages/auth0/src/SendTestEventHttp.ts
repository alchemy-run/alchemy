import * as auth0 from "@distilled.cloud/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { EventStream } from "./EventStream.ts";
import { makeOnResourceHttpBinding } from "./internal/BindingHttp.ts";
import { SendTestEvent, type SendTestEventRequest } from "./SendTestEvent.ts";

/**
 * {@link SendTestEvent} over the Management API
 * (`POST /event-streams/{id}/test`), with the host's own Machine to Machine
 * application.
 */
export const SendTestEventHttp = Layer.effect(
  SendTestEvent,
  Effect.gen(function* () {
    const bind = yield* makeOnResourceHttpBinding({
      tag: "Auth0.SendTestEvent",
      operation: auth0.postTestEvent,
      scopes: ["update:event_streams"],
      id: (stream: EventStream) => stream.eventStreamId,
    });
    return Effect.fn(function* (stream: EventStream) {
      const { op, id } = yield* bind(stream);
      return Effect.fn(`Auth0.SendTestEvent(${stream.LogicalId})`)(function* (
        request: SendTestEventRequest,
      ) {
        return yield* op({
          id: yield* id,
          event_type: request.eventType,
          ...(request.data !== undefined ? { data: request.data } : {}),
        });
      });
    });
  }),
);
