import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { ApiError } from "./DashboardApi.ts";
import { StackList, StackListEvents, StackListMessage } from "./StackList.ts";

const stacks = ["acme/fleet", "acme/web", "empty", "tools/nightly"];
const closed = { foldedGroups: [], openStacks: [] };
const props = { selection: null, state: closed, diagramButton: false, dark: false, reading: false };

describe("StackList", () => {
  it.effect("reveals the first stack on start and picks its first stage once it is open", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StackList, props);
      s.loaded("stacks", { stacks })
        .keepPending("health")
        .keepPending("session")
        .emitted(StackListEvents.Revealed({ stack: "acme/fleet" }))
        .props((p) => ({ ...p, state: { ...closed, openStacks: ["acme/fleet"] } }))
        .loaded("stages", { stack: "acme/fleet" }, { stack: "acme/fleet", stages: ["prod", "dev"] })
        .emitted(StackListEvents.Picked({ stack: "acme/fleet", stage: "prod" }));
    }),
  );

  it.effect(
    "with a stack of the address, opens nothing by itself and reads no stack that is gone",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(StackList, {
          ...props,
          selection: { stack: "acme/web", stage: "dev" },
          state: { foldedGroups: [], openStacks: ["gone"] },
        });
        s.loaded("stacks", { stacks })
          .loaded("health", { ok: true, stateStoreVersion: 9 })
          .loaded("session", { signOut: "/cdn-cgi/access/logout" })
          .expect(HtmlLocator.role("link", { name: "Sign out" }))
          .toHaveAttribute("href", "/cdn-cgi/access/logout")
          .expect(HtmlLocator.role("button", { name: "web" }))
          .toHaveAttribute("aria-expanded", "false")
          .expect(Locator.text("State store version 9"))
          .toExist();
        assert.deepStrictEqual(s.current.emitted, []);
      }),
  );

  it.effect("asks to fold a group and to open a stack, and a failed stack picks nothing", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(StackList, {
        ...props,
        selection: { stack: "empty", stage: "x" },
        state: { foldedGroups: ["tools"], openStacks: ["acme/fleet"] },
      });
      s.loaded("stacks", { stacks })
        .keepPending("health")
        .keepPending("session")
        .loadFailed(
          "stages",
          { stack: "acme/fleet" },
          ApiError.make({ message: "The state store request failed" }),
        )
        .send(StackListMessage.ClickedGroup({ group: "acme" }))
        .emitted(
          StackListEvents.RequestedState({
            state: { foldedGroups: ["tools", "acme"], openStacks: ["acme/fleet"] },
          }),
        )
        .send(StackListMessage.ClickedStack({ stack: "acme/web" }))
        .emitted(
          StackListEvents.RequestedState({
            state: { foldedGroups: ["tools"], openStacks: ["acme/fleet", "acme/web"] },
          }),
        );
      assert.deepStrictEqual(s.current.emitted, []);
    }),
  );

  it.effect("groups by the text before the first slash and folds a group", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StackList, {
        ...props,
        selection: { stack: "empty", stage: "x" },
        state: { ...closed, foldedGroups: ["acme"] },
      });
      s.loaded("stacks", { stacks })
        .keepPending("health")
        .keepPending("session")
        .expect(HtmlLocator.role("button", { name: "acme" }))
        .toExist()
        .expect(Locator.text("web"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "tools/nightly" }))
        .toExist();
    }),
  );

  it.effect("shows a group of the second level with the rest of each name, and folds it", () =>
    Effect.gen(function* () {
      const tree = { stacks: ["acme/platform/api", "acme/platform/apps/docs", "acme/web"] };
      const s = yield* HtmlScene.make(StackList, {
        ...props,
        selection: { stack: "acme/web", stage: "x" },
      });
      s.loaded("stacks", tree)
        .keepPending("health")
        .keepPending("session")
        .expect(HtmlLocator.role("button", { name: "apps/docs" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "platform" }))
        .emitted(
          StackListEvents.RequestedState({ state: { ...closed, foldedGroups: ["acme/platform"] } }),
        );

      const folded = yield* HtmlScene.make(StackList, {
        ...props,
        selection: { stack: "acme/web", stage: "x" },
        state: { ...closed, foldedGroups: ["acme/platform"] },
      });
      folded
        .loaded("stacks", tree)
        .keepPending("health")
        .keepPending("session")
        .expect(Locator.text("apps/docs"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "web" }))
        .toExist();
    }),
  );
});
