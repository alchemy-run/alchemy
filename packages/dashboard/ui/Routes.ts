import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/**
 * The page has one route: the Worker serves the UI on every path that is not `/api/*`. The selected
 * stage is in the path, `/stack/<stack>/<stage>`, so a reload or a shared link opens it: the last
 * segment is the stage, which Alchemy allows no `/` in, and the segments between are the stack.
 * `box=<box id>` is in the search while a box's details are open; a box id can hold `/`, so it is
 * not in the path. Any other path selects nothing.
 */
export const DashboardRoute = Route.union({
  Dashboard: Route.make("/*", {
    params: { "*": Schema.String },
    search: { box: Schema.optional(Schema.String) },
  }),
});
export type DashboardRoute = typeof DashboardRoute.Type;

/** The route of a stage. */
export const stageRoute = (stack: string, stage: string) =>
  DashboardRoute.Dashboard({ params: { "*": `stack/${stack}/${stage}` }, search: {} });

/** The stack and stage that a route's path names, or null. */
export function stageOf(route: DashboardRoute) {
  const [first, ...rest] = route.params["*"].split("/");
  const stage = rest.pop();
  const stack = rest.join("/");
  return first === "stack" && stack !== "" && stage !== undefined && stage !== ""
    ? { stack, stage }
    : null;
}

/** The box whose details are open: the route's `box`, when the route names a stage. */
export const boxOf = (route: DashboardRoute) =>
  stageOf(route) === null ? null : (route.search.box ?? null);

/** The address of `box` in a stage. */
export const boxHref = (stack: string, stage: string, box: string) =>
  DashboardRoute.print(
    DashboardRoute.Dashboard({ params: stageRoute(stack, stage).params, search: { box } }),
  );
