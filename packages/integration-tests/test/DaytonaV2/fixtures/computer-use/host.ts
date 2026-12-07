import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import * as Gateway from "alchemy/Gateway";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Exit from "effect/Exit";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import { fxName, NodeImage } from "../bindings/resources.ts";
import { CuTarget, TERMINAL_TITLE, TYPED_FILE } from "./resources.ts";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

/**
 * A shell prelude for launching desktop apps: the computer-use addon keeps its
 * apps (`xfce4-terminal`, …) under its own `bin`, and its X server's display
 * is the one socket in `/tmp/.X11-unix`.
 */
const DESKTOP_ENV = [
  `export PATH="$PATH:/opt/rlp/addons/computeruse/bin"`,
  `export DISPLAY="\${DISPLAY:-:$(ls /tmp/.X11-unix 2>/dev/null | sed -n 's/^X//p' | head -n1)}"`,
].join("\n");

/** What a base64 screenshot decodes to: its format, byte length and (for PNG) the IHDR size. */
const decodeImage = (base64: string) =>
  Effect.fromResult(Base64.decode(base64)).pipe(
    Effect.map((bytes) => {
      const png = PNG_MAGIC.every((b, i) => bytes[i] === b);
      const jpeg = JPEG_MAGIC.every((b, i) => bytes[i] === b);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return {
        format: png ? "png" : jpeg ? "jpeg" : "unknown",
        bytes: bytes.length,
        width: png ? view.getUint32(16) : null,
        height: png ? view.getUint32(20) : null,
      };
    }),
  );

/**
 * A deployed host driving the Linux desktop of `CuTarget` through its
 * `ConnectSandbox` handle's `computerUse` module: desktop start and status,
 * display info, screenshots, mouse, keyboard into a terminal window,
 * recordings, and stop. A scenario can outlast one request through the
 * preview proxy, so `/start/<name>` runs it in the background and
 * `/result/<name>` reports it. Every process or recording a scenario starts
 * is killed or deleted when it ends, pass or fail.
 */
export default class ComputerUseHost extends DaytonaV2.Sandbox<ComputerUseHost>()(
  "ComputerUseHost",
  { image: NodeImage, main: import.meta.url, public: true },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const target = yield* DaytonaV2.ConnectSandbox(CuTarget);
    const cu = target.computerUse;

    const status = Effect.suspend(() => cu.getComputerUseStatus());

    /** Start the desktop unless it is already up, then wait until it reports ready. */
    const ensureReady = Effect.gen(function* () {
      const before = yield* status;
      const started = yield* Clock.currentTimeMillis;
      if (before.desktop !== "ready") {
        // A desktop that is already starting answers DesktopNotReady; keep waiting for it.
        yield* cu.startComputerUse().pipe(Effect.catchTag("DesktopNotReady", () => Effect.void));
      }
      const after = yield* status.pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (s) => s.desktop === "ready" || s.desktop === "failed",
          times: 45,
        }),
      );
      if (after.desktop !== "ready") {
        return yield* Effect.fail(
          new Error(`desktop is ${after.desktop}: ${JSON.stringify(after.cause ?? null)}`),
        );
      }
      return {
        before: before.desktop,
        after,
        readyMs: (yield* Clock.currentTimeMillis) - started,
      };
    });

    /** The windows whose title carries `title`. */
    const windowsTitled = (title: string) =>
      Effect.suspend(() => cu.displayWindows()).pipe(
        Effect.map((r) => r.windows.filter((w) => w.title.includes(title))),
      );

    const scenarios: Record<
      string,
      Effect.Effect<object, unknown, RuntimeContext | Scope.Scope>
    > = {
      // Start the desktop and read its status, processes and display.
      desktop: Effect.gen(function* () {
        const ready = yield* ensureReady;
        const processes = yield* cu.desktopProcessStatus();
        const entries = Object.entries(processes).flatMap(([name, p]) =>
          p === undefined ? [] : [{ name, running: p.Running, failed: p.Failed }],
        );
        const display = yield* cu.displayInfo();
        const first = display.displays[0];
        return {
          before: ready.before,
          readyMs: ready.readyMs,
          desktop: ready.after.desktop,
          status: ready.after.status,
          environment: ready.after.environment ?? null,
          resolution: ready.after.resolution ?? null,
          processCount: entries.length,
          allRunning: entries.length > 0 && entries.every((p) => p.running && !p.failed),
          displays: display.displays.length,
          display:
            first === undefined
              ? null
              : { width: first.width, height: first.height, x: first.x, y: first.y },
        };
      }),

      // Full, region and compressed screenshots.
      screenshot: Effect.gen(function* () {
        yield* ensureReady;
        const display = yield* cu.displayInfo();
        const full = yield* cu.screenshot();
        const region = yield* cu.screenshotRegion({
          x: "10",
          y: "20",
          width: "200",
          height: "100",
        });
        const jpeg = yield* cu.screenshotCompressed({ format: "jpeg", quality: "60" });
        return {
          display: { width: display.displays[0]?.width, height: display.displays[0]?.height },
          full: { ...(yield* decodeImage(full.screenshot)), sizeBytes: full.sizeBytes },
          region: yield* decodeImage(region.screenshot),
          jpeg: { ...(yield* decodeImage(jpeg.screenshot)), sizeBytes: jpeg.sizeBytes },
        };
      }),

      // Move, click, drag and scroll the mouse, reading the position back each time.
      mouse: Effect.gen(function* () {
        yield* ensureReady;
        const moved = yield* cu.moveMouse({ x: 321, y: 234 });
        const afterMove = yield* cu.mousePosition();
        const shot = yield* cu.screenshot({ showCursor: "true" });
        const clicked = yield* cu.mouseClick({ x: 400, y: 300 });
        const afterClick = yield* cu.mousePosition();
        const dragged = yield* cu.mouseDrag({ startX: 100, startY: 120, endX: 500, endY: 420 });
        const afterDrag = yield* cu.mousePosition();
        const scrolled = yield* cu.mouseScroll({ x: 640, y: 360, direction: "down", amount: 2 });
        const afterScroll = yield* cu.mousePosition();
        const point = (p: { readonly x: number; readonly y: number }) => ({ x: p.x, y: p.y });
        return {
          moved: point(moved),
          afterMove: point(afterMove),
          cursorInScreenshot:
            shot.cursorPosition === undefined || shot.cursorPosition === null
              ? null
              : point(shot.cursorPosition),
          clicked: point(clicked),
          afterClick: point(afterClick),
          dragged: point(dragged),
          afterDrag: point(afterDrag),
          scrolled: scrolled.success,
          afterScroll: point(afterScroll),
        };
      }),

      // Type a command into a terminal window, run it with Return, and close the terminal with ctrl+d.
      keyboard: Effect.gen(function* () {
        yield* ensureReady;
        yield* target.exec(["rm", "-f", TYPED_FILE]);
        const which = yield* target.exec(
          `${DESKTOP_ENV}\ncommand -v xterm || command -v xfce4-terminal || true`,
        );
        const terminal = which.stdout.trim().split("/").pop() || null;
        if (terminal === null) {
          return yield* Effect.fail(new Error("no xterm or xfce4-terminal in the desktop"));
        }
        const proc = yield* target.start([
          "sh",
          "-c",
          [
            DESKTOP_ENV,
            `if command -v xterm >/dev/null; then exec xterm -T ${TERMINAL_TITLE} -e sh; fi`,
            `exec xfce4-terminal --disable-server -T ${TERMINAL_TITLE} -x sh`,
          ].join("\n"),
        ]);
        return yield* Effect.gen(function* () {
          const opened = yield* windowsTitled(TERMINAL_TITLE).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (ws) => ws.length > 0,
              times: 30,
            }),
          );
          const window = opened[0];
          if (window === undefined) {
            return yield* Effect.fail(new Error(`no ${TERMINAL_TITLE} window appeared`));
          }
          yield* cu.mouseClick({
            x: window.x + Math.floor(window.width / 2),
            y: window.y + Math.floor(window.height / 2),
          });
          yield* cu.keyboardType({ text: `echo typed-by-cu > ${TYPED_FILE}` });
          yield* cu.keyboardKey({ key: "Return" });
          const typed = yield* target.exec(`cat ${TYPED_FILE} 2>/dev/null || true`).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (r) => r.stdout.includes("typed-by-cu"),
              times: 20,
            }),
          );
          // ctrl+d ends the terminal's shell, which closes its window.
          yield* cu.keyboardHotkey({ keys: "ctrl+d" });
          const remaining = yield* windowsTitled(TERMINAL_TITLE).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (ws) => ws.length === 0,
              times: 20,
            }),
          );
          return {
            terminal,
            window: { titled: window.title.includes(TERMINAL_TITLE), width: window.width > 0 },
            typed: typed.stdout.trim(),
            closed: remaining.length === 0,
          };
        }).pipe(Effect.ensuring(proc.kill("SIGKILL").pipe(Effect.ignore)));
      }),

      // Record the desktop, stop, list, and delete the recording.
      recording: Effect.gen(function* () {
        yield* ensureReady;
        const label = fxName(stage, "rec");
        const started = yield* cu.startRecording({ label });
        const id = started.id;
        return yield* Effect.gen(function* () {
          yield* cu.moveMouse({ x: 200, y: 200 });
          yield* Effect.sleep("2 seconds");
          yield* cu.moveMouse({ x: 600, y: 400 });
          yield* cu.stopRecording({ id });
          const finished = yield* cu.getRecording({ id }).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("500 millis"),
              until: (r) => r.status === "completed" || r.status === "failed",
              times: 30,
            }),
          );
          const listed = yield* cu.listRecordings();
          yield* cu.deleteRecording({ id });
          const after = yield* cu.listRecordings();
          return {
            startedStatus: started.status,
            labelled: started.fileName.startsWith(label),
            finalStatus: finished.status,
            hasEnd: typeof finished.endTime === "string",
            sizeBytes: finished.sizeBytes ?? 0,
            listed: listed.recordings.some((r) => r.id === id),
            gone: !after.recordings.some((r) => r.id === id),
          };
        }).pipe(
          Effect.ensuring(
            cu
              .stopRecording({ id })
              .pipe(Effect.ignore, Effect.andThen(cu.deleteRecording({ id }).pipe(Effect.ignore))),
          ),
        );
      }),

      // Stop the desktop; display calls then answer DesktopNotReady.
      stop: Effect.gen(function* () {
        yield* ensureReady;
        const stopped = yield* cu.stopComputerUse();
        const after = yield* status.pipe(
          Effect.repeat({
            schedule: Schedule.spaced("1 second"),
            until: (s) => s.desktop !== "ready",
            times: 20,
          }),
        );
        const refused = yield* cu.displayInfo().pipe(
          Effect.as(false),
          Effect.catchTag("DesktopNotReady", () => Effect.succeed(true)),
        );
        return {
          message: stopped.message.length > 0,
          desktop: after.desktop,
          status: after.status,
          displayRefused: refused,
        };
      }),
    };

    const jobs = yield* Ref.make(
      new Map<
        string,
        { readonly done: boolean; readonly value?: unknown; readonly error?: string }
      >(),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, action, name] = new URL(request.url, "http://host").pathname.split("/");
        const scenario = name === undefined ? undefined : scenarios[name];
        if (action === "start" && scenario !== undefined) {
          // A start while the scenario still runs (a retried test) is refused, and
          // the caller polls the running one instead of racing a second.
          const started = yield* Ref.modify(jobs, (m) => {
            const current = m.get(name!);
            return current !== undefined && !current.done
              ? ([false, m] as const)
              : ([true, new Map(m).set(name!, { done: false })] as const);
          });
          if (!started) return HttpServerResponse.text("running", { status: 409 });
          yield* scenario.pipe(
            Effect.scoped,
            Effect.exit,
            Effect.flatMap((exit) =>
              Ref.update(jobs, (m) =>
                new Map(m).set(
                  name!,
                  Exit.isSuccess(exit)
                    ? { done: true, value: exit.value }
                    : { done: true, error: Cause.pretty(exit.cause) },
                ),
              ),
            ),
            Effect.forkDetach,
          );
          return HttpServerResponse.text("started", { status: 202 });
        }
        if (action === "result" && scenario !== undefined) {
          return yield* HttpServerResponse.json(
            (yield* Ref.get(jobs)).get(name!) ?? { done: false },
          );
        }
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catch((e) => Effect.succeed(HttpServerResponse.text(String(e), { status: 500 }))),
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        DaytonaV2.ConnectSandboxHttp,
        // The host runs this suite's own code, so its keys may live in the sandbox.
        Gateway.Unprotected,
      ),
    ),
  ),
) {}
