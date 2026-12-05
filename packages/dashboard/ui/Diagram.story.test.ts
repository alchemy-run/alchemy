import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import {
  accountsPreviewStage,
  accountsStage,
  fleetStage,
  libraryStage,
  mailStage,
} from "../dev/Fixtures.ts";
import {
  assembleStagePayload,
  parseWithoutSecretValues,
  rowRecord,
} from "../src/internal/Sanitize.ts";
import type { StackBoxChanges } from "../src/internal/UiStateSchema.ts";
import { DiagramEvents, DiagramMessage, DiagramNoDeps, TrackCanvas } from "./Diagram.ts";
import { InspectorNoDeps } from "./Inspector.ts";
import { arrangeDiagram, layoutDiagram } from "./Layout.ts";
import { SummaryBarNoDeps } from "./SummaryBar.ts";

const stageOf = (rows: ReadonlyArray<{ fqn: string }>) =>
  assembleStagePayload({
    stack: "acme/fleet",
    stage: "prod",
    rows: rows.map((row) =>
      rowRecord({ fqn: row.fqn, state: parseWithoutSecretValues(JSON.stringify(row)) }),
    ),
    outputUrls: [],
  });

const payload = stageOf(fleetStage(2));
const stageProps = { stack: "acme/fleet", stage: "prod" };

describe("what a stage shows", () => {
  it.effect(
    "a box says where it is reached, what starts it, its name, and what belongs to it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(DiagramNoDeps, {
          ...stageProps,
          selected: null,
          boxChanges: null,
        });
        s.loaded("stage", stageOf(libraryStage()))
          .expect(HtmlLocator.role("link", { name: "www.library.acme.dev" }))
          .toExist()
          .expect(Locator.text("Every 6 hours at :17, 8 times an hour, hourly at :47"))
          .toExist()
          .expect(Locator.text("acme-library-search"))
          .toExist()
          .expect(Locator.text("Custom Alert ReaderFailures > 5 in 15m"))
          .toExist()
          .expect(Locator.text("Kept on destroy"))
          .toExist()
          .expect(Locator.text(" more"))
          .toBeAbsent();

        // A row of a preview that is not finished says so on its item, and a URL variable of no box
        // links to its host.
        s.loaded("stage", stageOf(accountsPreviewStage()))
          .expect(Locator.text("Account API Token EmailToken Email Sending Write creating"))
          .toExist()
          .expect(HtmlLocator.role("link", { name: "hooks.acme.dev" }))
          .toExist()
          .expectMount(TrackCanvas());
      }),
  );

  it("draws a line each way between two boxes that use each other", () => {
    const { lines } = layoutDiagram(stageOf(mailStage()).diagram);
    assert.deepStrictEqual(
      lines.map(({ labels, arrow, back }) => ({ labels, arrow, back })),
      [
        { labels: ["CONVEX_SITE_URL"], arrow: "end", back: true },
        { labels: ["MAIL_WORKER_URL"], arrow: "end", back: false },
      ],
    );
  });

  it("moves a box named constructor only by a change of its own", () => {
    const row = {
      fqn: "constructor",
      logicalId: "constructor",
      resourceType: "Cloudflare.Worker",
      status: "created",
      downstream: [],
    };
    const layout = layoutDiagram(stageOf([row]).diagram);
    assert.deepStrictEqual(arrangeDiagram(layout, {}).placed, layout.placed);
    const change = { dx: 10, dy: 0, width: null, height: null };
    assert.deepStrictEqual(
      arrangeDiagram(layout, { constructor: change }).placed.map(({ x }) => x),
      layout.placed.map(({ x }) => x + 10),
    );
  });

  it("gives each line a point of its own on the side of a box", () => {
    for (const stage of [mailStage(), libraryStage()]) {
      const points = layoutDiagram(stageOf(stage).diagram)
        .lines.flatMap(({ start, end }) => [start, end])
        .map(({ x, y }) => `${x},${y}`);
      assert.strictEqual(new Set(points).size, points.length);
    }
  });

  it.effect("the details list what a box uses, its variables by name, and its resources", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InspectorNoDeps, { ...stageProps, box: "Site" });
      s.loaded("stage", stageOf(accountsStage()))
        .expect(Locator.text("Convex Deployment, production"))
        .toExist()
        .expect(Locator.text("Hub (ISSUER_URL)"))
        .toExist()
        .expect(Locator.text("Used by"))
        .toBeAbsent()
        .expect(Locator.text("CLIENT_SECRET secret"))
        .toExist()
        .expect(Locator.text("ISSUER_URL auth.acme.dev"))
        .toExist()
        .expect(Locator.text("EmailToken"))
        .toExist();
    }),
  );

  it.effect("the header lists each row that is not finished, and no counts", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SummaryBarNoDeps, {
        ...stageProps,
        stacksButton: false,
      });
      s.loaded("stage", stageOf(accountsPreviewStage()))
        .expect(Locator.text("EmailToken creating"))
        .toExist()
        .expect(Locator.text("Comment creating"))
        .toExist()
        .expect(Locator.text("resources"))
        .toBeAbsent();
      s.loaded("stage", stageOf(accountsStage()))
        .expect(HtmlLocator.role("list", { name: "Not finished" }))
        .toBeAbsent();
    }),
  );
});

describe("Diagram", () => {
  it.effect("a later answer keeps the pan and zoom and flashes the boxes it changed", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(DiagramNoDeps, {
        stack: "acme/fleet",
        stage: "prod",
        selected: null,
        boxChanges: null,
      });
      s.loaded("stage", payload).send(DiagramMessage.ResizedCanvas({ width: 400, height: 600 }));
      assert.deepStrictEqual(s.model.changed, []);
      s.send(DiagramMessage.ClickedZoomIn());
      const view = s.model.view;

      const rows = fleetStage(3).map((row) =>
        row.fqn === "Worker 01" ? { ...row, status: "updating" } : row,
      );
      s.loaded("stage", stageOf(rows));
      assert.deepStrictEqual(s.model.view, view);
      assert.deepStrictEqual(s.model.changed, ["Cache 02", "Worker 01", "Worker 02"]);
    }),
  );

  it.effect("pans and pinches with two fingers, and a tap on the canvas clears the selection", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(DiagramNoDeps, {
        stack: "acme/fleet",
        stage: "prod",
        selected: "Worker 00",
        boxChanges: null,
      });
      s.loaded("stage", payload).send(DiagramMessage.ResizedCanvas({ width: 400, height: 600 }));
      const fitted = s.model.view;
      assert.isAtMost(fitted.scale, 1);

      // The fingers move apart from 100 to 200 px: the view doubles about their centre, (150, 100),
      // and moves by the 50 px their centre moved.
      s.send(DiagramMessage.TouchedCanvas({ pointerId: 1, x: 100, y: 100, box: false }))
        .send(DiagramMessage.TouchedCanvas({ pointerId: 2, x: 200, y: 100, box: true }))
        .send(DiagramMessage.MovedTouch({ pointerId: 2, x: 300, y: 100 }));
      const scale = Math.min(2.5, fitted.scale * 2);
      const ratio = scale / fitted.scale;
      assert.deepStrictEqual(s.model.view, {
        scale,
        x: 150 - (150 - fitted.x) * ratio + 50,
        y: 100 - (100 - fitted.y) * ratio,
      });
      // Lifting the fingers after a pinch is no tap.
      s.send(DiagramMessage.LiftedTouch({ pointerId: 1, x: 100, y: 100 })).send(
        DiagramMessage.LiftedTouch({ pointerId: 2, x: 300, y: 100 }),
      );
      assert.deepStrictEqual(s.current.emitted, []);

      // A finger on a box is no tap on the canvas; one on the canvas that hardly moves is.
      s.send(DiagramMessage.TouchedCanvas({ pointerId: 3, x: 50, y: 50, box: true })).send(
        DiagramMessage.LiftedTouch({ pointerId: 3, x: 50, y: 50 }),
      );
      assert.deepStrictEqual(s.current.emitted, []);
      s.send(DiagramMessage.TouchedCanvas({ pointerId: 4, x: 50, y: 50, box: false }))
        .send(DiagramMessage.LiftedTouch({ pointerId: 4, x: 53, y: 52 }))
        .emitted(DiagramEvents.RequestedSelect({ box: null }));
    }),
  );

  it.effect(
    "moves and resizes a box by its handles, asks to save that for the stack, and resets it",
    () =>
      Effect.gen(function* () {
        const make = (boxChanges: StackBoxChanges | null) =>
          Effect.map(
            Story.make(DiagramNoDeps, {
              stack: "acme/fleet",
              stage: "prod",
              selected: null,
              boxChanges,
            }),
            (s) =>
              s
                .loaded("stage", payload)
                .send(DiagramMessage.ResizedCanvas({ width: 400, height: 600 })),
          );
        const s = yield* make(null);
        const fitted = s.model.view;
        s.send(DiagramMessage.ClickedZoomIn());
        const { scale } = s.model.view;

        // A drag of the move bar moves the box by the drag at the diagram's zoom, in whole pixels.
        s.send(
          DiagramMessage.PressedBoxHandle({
            box: "Worker 00",
            handle: "move",
            pointerId: 1,
            x: 100,
            y: 100,
          }),
        )
          .send(DiagramMessage.MovedBoxHandle({ x: 140, y: 80 }))
          .send(DiagramMessage.ReleasedBoxHandle());
        const moved = {
          dx: Math.round(40 / scale),
          dy: Math.round(-20 / scale),
          width: null,
          height: null,
        };
        s.emitted(
          DiagramEvents.ChangedBoxes({ stack: "acme/fleet", changes: { "Worker 00": moved } }),
        );

        // A drag of the grip sizes the box, within 160 to 640 wide and 72 to 800 high.
        const saved = yield* make({ "Worker 00": moved });
        saved
          .send(
            DiagramMessage.PressedBoxHandle({
              box: "Worker 00",
              handle: "resize",
              pointerId: 2,
              x: 0,
              y: 0,
            }),
          )
          .send(DiagramMessage.MovedBoxHandle({ x: 5000, y: -5000 }))
          .send(DiagramMessage.ReleasedBoxHandle())
          .emitted(
            DiagramEvents.ChangedBoxes({
              stack: "acme/fleet",
              changes: { "Worker 00": { ...moved, width: 640, height: 72 } },
            }),
          );

        // Reset layout asks for no changes and fits the diagram without them.
        saved
          .send(DiagramMessage.ClickedResetLayout())
          .emitted(DiagramEvents.ChangedBoxes({ stack: "acme/fleet", changes: {} }));
        assert.deepStrictEqual(saved.model.view, fitted);
      }),
  );
});
