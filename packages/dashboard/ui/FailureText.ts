import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ApiError } from "./DashboardApi.ts";

/** What a failed query says to do: the API's message, or a fixed text for a defect. */
export const failureText = (failure: AsyncResult.Failure<unknown, ApiError>) =>
  Option.match(Cause.findErrorOption(failure.cause), {
    onNone: () => "The dashboard failed. Reload the page.",
    onSome: (error) => error.message,
  });
