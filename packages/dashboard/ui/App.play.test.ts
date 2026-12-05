import { assert, describe, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { fleetStage } from "../dev/Fixtures.ts";
import {
  memoryUiState,
  mockStateStore,
  openGate,
  serveDashboard,
  storeClient,
} from "../dev/MockStateStore.ts";
import type { AlchemyState, Gate, UiState } from "../src/Services.ts";
import { App } from "./App.ts";
import { DashboardRoute, stageRoute } from "./Routes.ts";
import { DEFAULT_PANES } from "./Settings.ts";

/** The page's HTTP client: the Worker's router, which records each answer in `answers`. */
const routerClient = (
  state: AlchemyState["Service"],
  answers: string[] = [],
  gate?: Gate["Service"],
  uiState?: UiState["Service"],
) =>
  // The browser resolves the client's paths against the page.
  HttpClient.make((request, url) =>
    Effect.promise(async () => {
      const response = await serveDashboard(
        new Request(url, { headers: request.headers }),
        state,
        gate,
        uiState,
      );
      answers.push(`${url.pathname} ${response.status}`);
      return HttpClientResponse.fromWeb(request, response);
    }),
  ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example")));

/** The page at the address of `route`, over `client`, with its Router and history. */
const playAt = (
  route: DashboardRoute,
  client: HttpClient.HttpClient,
  openStacks: ReadonlyArray<string> = [],
) => {
  const history = Router.memoryHistory(DashboardRoute.print(route));
  return Effect.gen(function* () {
    // Built in the test's scope: the Router keeps hearing the history until the test ends.
    const context = yield* Layer.build(
      Layer.mergeAll(
        Router.memory({ routes: DashboardRoute, history }),
        Layer.succeed(HttpClient.HttpClient, client),
        KeyValueStore.layerMemory,
        TestMediaQueries.layer,
      ),
    );
    const play = yield* HtmlPlay.make(App, {
      route,
      initialTheme: null,
      initialPanes: DEFAULT_PANES,
      initialStackList: { foldedGroups: [], openStacks },
      initialBoxChanges: {},
      initialPhone: false,
    }).pipe(Effect.provideContext(context));
    return { play, history, router: Context.get(context, Router.Router) };
  });
};

// The whole page on TestHost: its HTTP client is the Worker's router over the mock store, and the
// TestClock owns time.
describe("App as a Play", () => {
  it.effect(
    "opens the stacks of the person's saved stack list, and not the stack of the address",
    () =>
      Effect.gen(function* () {
        const state = storeClient(
          mockStateStore({
            "acme/fleet": { prod: { rows: fleetStage(1) } },
            "acme/web": { prod: { rows: fleetStage(1) }, dev: { rows: fleetStage(1) } },
          }),
        );
        const uiState = memoryUiState();
        yield* uiState.setPersonal("ada", {
          stackList: { foldedGroups: [], openStacks: ["acme/web"] },
        });
        const { play } = yield* playAt(
          stageRoute("acme/fleet", "prod"),
          routerClient(state, [], openGate(undefined, "ada"), uiState),
        );
        yield* play
          .expect(HtmlLocator.role("button", { name: "web" }))
          .toHaveAttribute("aria-expanded", "true");
        yield* play.expect(HtmlLocator.role("link", { name: "dev" })).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "fleet" }))
          .toHaveAttribute("aria-expanded", "false");
      }).pipe(Effect.provide(TestHost.layer())),
  );

  it.effect(
    "a followed stage link adds an entry: Back shows the stage before, Forward the next",
    () =>
      Effect.gen(function* () {
        const state = storeClient(
          mockStateStore({
            "acme/web": { prod: { rows: fleetStage(1) }, dev: { rows: fleetStage(1) } },
          }),
        );
        const { play, history, router } = yield* playAt(
          stageRoute("acme/web", "prod"),
          routerClient(state),
          ["acme/web"],
        );
        const shown = (stage: string) =>
          play
            .expect(HtmlLocator.role("link", { name: stage }))
            .toHaveAttribute("aria-current", "page");
        yield* shown("prod");
        // What `BrowserRouter` does with a plain click on the link.
        yield* router.navigate(DashboardRoute.print(stageRoute("acme/web", "dev")));
        yield* TestHost.settle;
        yield* shown("dev");
        assert.deepStrictEqual(history.entries(), ["/stack/acme/web/prod", "/stack/acme/web/dev"]);
        history.go(-1);
        yield* TestHost.settle;
        yield* shown("prod");
        history.go(1);
        yield* TestHost.settle;
        yield* shown("dev");
      }).pipe(Effect.provide(TestHost.layer())),
  );

  it.effect("a box's details have an address: opening pushes it, and Close goes Back", () =>
    Effect.gen(function* () {
      const state = storeClient(mockStateStore({ "acme/web": { prod: { rows: fleetStage(1) } } }));
      const { play, history } = yield* playAt(stageRoute("acme/web", "prod"), routerClient(state));
      const details = HtmlLocator.role("complementary", { name: "Worker 00 details" });
      const open = () =>
        Effect.andThen(play.click(HtmlLocator.role("button", { name: "Worker 00" })), () =>
          play.expect(details).toExist(),
        );
      const close = () =>
        Effect.andThen(play.click(HtmlLocator.role("button", { name: "Close" })), () =>
          play.expect(details).toBeAbsent(),
        );
      yield* open();
      assert.deepStrictEqual(history.entries(), [
        "/stack/acme/web/prod",
        "/stack/acme/web/prod?box=Worker+00",
      ]);
      yield* close();
      assert.strictEqual(history.index(), 0);
      // Forward opens them again, and Close still goes Back.
      history.go(1);
      yield* TestHost.settle;
      yield* play.expect(details).toExist();
      yield* close();
      assert.strictEqual(history.index(), 0);
      assert.strictEqual(history.entries().length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  );

  it.effect("the first stage picked on a bare address takes its place in history", () =>
    Effect.gen(function* () {
      const state = storeClient(
        mockStateStore({ "acme/fleet": { prod: { rows: fleetStage(1) } } }),
      );
      const { play, history } = yield* playAt(
        DashboardRoute.Dashboard({ params: { "*": "" }, search: {} }),
        routerClient(state),
      );
      yield* play
        .expect(HtmlLocator.role("link", { name: "prod" }))
        .toHaveAttribute("aria-current", "page");
      assert.deepStrictEqual(history.entries(), ["/stack/acme/fleet/prod"]);
    }).pipe(Effect.provide(TestHost.layer())),
  );

  it.effect(
    "reads by itself: shows a change of the stage and a new stage of the list, and reads nothing while hidden",
    () =>
      Effect.gen(function* () {
        let rows = fleetStage(2);
        const stages: Record<string, { readonly rows: ReturnType<typeof fleetStage> }> = {
          prod: {
            get rows() {
              return rows;
            },
          },
        };
        const state = storeClient(mockStateStore({ "acme/fleet": stages }));
        const answers: string[] = [];
        const reads = (path: string) => answers.filter((answer) => answer.startsWith(`${path} `));
        const { play } = yield* playAt(
          stageRoute("acme/fleet", "prod"),
          routerClient(state, answers),
          ["acme/fleet"],
        );
        /** Moves the clock, then lets the reads that it started answer. */
        const wait = (duration: `${number} seconds`) =>
          Effect.andThen(TestClock.adjust(duration), TestHost.settle);

        yield* play.expect(HtmlLocator.role("link", { name: "prod" })).toExist();
        assert.deepStrictEqual(reads("/api/stage"), ["/api/stage 200"]);

        // A quiet stage is read every 10 s, and so are the lists; an unchanged stage answers 304.
        yield* wait("9 seconds");
        assert.strictEqual(reads("/api/stage").length, 1);
        yield* wait("1 seconds");
        assert.deepStrictEqual(reads("/api/stage"), ["/api/stage 200", "/api/stage 304"]);
        assert.strictEqual(reads("/api/stacks").length, 2);
        assert.strictEqual(reads("/api/stages").length, 2);

        // A deploy starts a row and makes a stage: both show, and the next reads are 2 s apart.
        rows = rows.map((row) => (row.fqn === "Worker 01" ? { ...row, status: "creating" } : row));
        stages.dev = { rows: fleetStage(1) };
        yield* wait("10 seconds");
        yield* play.expect(Locator.text("creating")).toExist();
        yield* play.expect(HtmlLocator.role("link", { name: "dev" })).toExist();
        const changed = reads("/api/stage").length;
        yield* wait("2 seconds");
        assert.strictEqual(reads("/api/stage").length, changed + 1);

        // A hidden page reads nothing. A page that shows again reads at once.
        yield* TestHost.setVisible(false).pipe(Effect.andThen(TestHost.settle));
        const hidden = answers.length;
        yield* wait("60 seconds");
        assert.strictEqual(answers.length, hidden);
        yield* TestHost.setVisible(true).pipe(Effect.andThen(TestHost.settle));
        assert.deepStrictEqual(answers.slice(hidden).sort(), [
          "/api/stacks 200",
          "/api/stage 304",
          "/api/stages 200",
        ]);
      }).pipe(Effect.provide(TestHost.layer())),
  );
});
