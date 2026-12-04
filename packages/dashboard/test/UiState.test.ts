import { describe, expect, it } from "vitest";
import {
  memoryUiState,
  mockStateStore,
  openGate,
  serveDashboard,
  storeClient,
} from "../dev/MockStateStore.ts";
import type { UiState } from "../src/Services.ts";

const ORIGIN = "https://dashboard.example";
const state = storeClient(mockStateStore());

/** A caller of the dashboard as `person`, over `uiState`. */
const caller = (person: string, uiState: UiState["Service"]) => ({
  get: async () => {
    const response = await serveDashboard(
      new Request(`${ORIGIN}/api/ui-state`),
      state,
      openGate(undefined, person),
      uiState,
    );
    return { status: response.status, body: await response.json() };
  },
  put: async (path: string, body: string, headers: Record<string, string> = {}) => {
    const response = await serveDashboard(
      new Request(`${ORIGIN}${path}`, {
        method: "PUT",
        body,
        headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      }),
      state,
      openGate(undefined, person),
      uiState,
    );
    return response.status;
  },
});

const moved = { "Worker 00": { dx: 10, dy: -4, width: null, height: 120 } };
const part = (name: string) => `/api/ui-state/personal/${name}`;
const STACK_LIST = part("stackList");
const emptyList = JSON.stringify({ foldedGroups: [], openStacks: [] });

describe("/api/ui-state", () => {
  it("keeps the box changes for everyone and each part of a person's state for that person", async () => {
    const uiState = memoryUiState();
    const ada = caller("ada", uiState);
    const grace = caller("grace", uiState);
    expect(await ada.get()).toEqual({ status: 200, body: { boxes: {}, personal: {} } });

    expect(await ada.put("/api/ui-state/boxes?stack=acme%2Ffleet", JSON.stringify(moved))).toBe(
      204,
    );
    const stackList = { foldedGroups: ["acme"], openStacks: ["tools/nightly"] };
    const desktopPanes = {
      leftDesktopOpen: false,
      leftDesktopWidthPx: 300,
      rightDesktopWidthPx: 420,
    };
    expect(await ada.put(STACK_LIST, JSON.stringify(stackList))).toBe(204);
    expect(await ada.put(part("desktopPanes"), JSON.stringify(desktopPanes))).toBe(204);
    expect(await ada.put(part("mobilePane"), JSON.stringify("left"))).toBe(204);
    expect(await ada.put(part("theme"), JSON.stringify("dark"))).toBe(204);
    // A part is written whole and alone: the others stay.
    expect(await ada.put(part("mobilePane"), JSON.stringify("right"))).toBe(204);
    expect((await ada.get()).body).toEqual({
      boxes: { "acme/fleet": moved },
      personal: { stackList, desktopPanes, mobilePane: "right", theme: "dark" },
    });
    expect((await grace.get()).body).toEqual({ boxes: { "acme/fleet": moved }, personal: {} });

    // Reset layout writes no changes, which removes the stack's entry.
    expect(await grace.put("/api/ui-state/boxes?stack=acme%2Ffleet", "{}")).toBe(204);
    expect((await ada.get()).body).toMatchObject({ boxes: {} });
  });

  it("refuses a body of another shape, a number that is not finite or out of range, and one over 64 KiB", async () => {
    const ada = caller("ada", memoryUiState());
    const boxes = (body: string) => ada.put("/api/ui-state/boxes?stack=web", body);
    expect(await boxes("{")).toBe(400);
    expect(await boxes(JSON.stringify({ "Worker 00": { dx: "1" } }))).toBe(400);
    expect(await boxes(`{"Worker 00":{"dx":1e999,"dy":0,"width":null,"height":null}}`)).toBe(400);
    expect(await boxes(`{"Worker 00":{"dx":0,"dy":0,"width":-5,"height":null}}`)).toBe(400);
    expect(await ada.put(STACK_LIST, JSON.stringify(["acme"]))).toBe(400);
    expect(
      await ada.put(
        part("desktopPanes"),
        `{"leftDesktopOpen":true,"leftDesktopWidthPx":-5,"rightDesktopWidthPx":384}`,
      ),
    ).toBe(400);
    expect(await ada.put(part("theme"), JSON.stringify("blue"))).toBe(400);
    expect(await ada.put(part("nothing"), JSON.stringify("x"))).toBe(404);
    expect(
      await ada.put(
        STACK_LIST,
        JSON.stringify({ foldedGroups: ["x".repeat(70_000)], openStacks: [] }),
      ),
    ).toBe(413);
    expect(await ada.put("/api/ui-state/boxes", "{}")).toBe(400);
    expect((await ada.get()).body).toEqual({ boxes: {}, personal: {} });
  });

  it("refuses a write from another site, of another type, or by another method", async () => {
    const ada = caller("ada", memoryUiState());
    expect(await ada.put(STACK_LIST, emptyList, { origin: "https://evil.example" })).toBe(403);
    expect(await ada.put(STACK_LIST, emptyList, { "content-type": "text/plain" })).toBe(415);
    const post = await serveDashboard(
      new Request(`${ORIGIN}${STACK_LIST}`, { method: "POST", body: emptyList }),
      state,
      openGate(undefined, "ada"),
      memoryUiState(),
    );
    expect(post.status).toBe(405);
    expect((await ada.get()).body).toMatchObject({ personal: {} });
  });
});
