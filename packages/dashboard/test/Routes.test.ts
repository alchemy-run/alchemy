import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";
import { DashboardRoute, stageOf, stageRoute } from "../ui/Routes.ts";

describe("the address of a stage", () => {
  it("prints the stack's slashes as segments and reads back a name with % ? # and a space", () => {
    const href = DashboardRoute.print(stageRoute("acme/my site?#%", "pr-12"));
    expect(href).toBe("/stack/acme/my%20site%3F%23%25/pr-12");
    expect(Option.map(DashboardRoute.parse(href), stageOf)).toEqual(
      Option.some({ stack: "acme/my site?#%", stage: "pr-12" }),
    );
  });
});
