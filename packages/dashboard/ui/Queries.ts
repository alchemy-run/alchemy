// The dashboard API as queries. The store tells no one of a change, so the page asks again: the
// lists of stacks and stages every 10 s while the page is visible, and the open stage as App.ts
// says.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { Query } from "effect/ui";
import { Health, Session, StagePayload, Stacks, Stages } from "../src/internal/Schema.ts";
import { ApiError, DashboardApi } from "./DashboardApi.ts";

/** The answer of a query, which stays while a later read is under way or failed. */
export const answerOf = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  result.pipe(AsyncResult.value, Option.getOrNull);

export class GetHealth extends Query.Service<GetHealth>()("dashboard/GetHealth", {
  success: Health,
  error: ApiError,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.health;
    }),
  );
}

export class GetSession extends Query.Service<GetSession>()("dashboard/GetSession", {
  success: Session,
  error: ApiError,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.session;
    }),
  );
}

export class GetStacks extends Query.Service<GetStacks>()("dashboard/GetStacks", {
  success: Stacks,
  error: ApiError,
  staleTime: "Infinity",
  refetchInterval: "10 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return () => api.stacks;
    }),
  );
}

export class GetStages extends Query.Service<GetStages>()("dashboard/GetStages", {
  args: { stack: Schema.String },
  success: Stages,
  error: ApiError,
  staleTime: "Infinity",
  refetchInterval: "10 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ stack }) => api.stages(stack);
    }),
  );
}

export class GetStage extends Query.Service<GetStage>()("dashboard/GetStage", {
  args: { stack: Schema.String, stage: Schema.String },
  success: StagePayload,
  error: ApiError,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ stack, stage }) => Effect.map(api.stage(stack, stage), ({ payload }) => payload);
    }),
  );
}
