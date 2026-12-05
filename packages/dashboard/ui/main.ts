import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "./App.ts";
import { PHONE } from "./Panes.ts";
import { DashboardRoute } from "./Routes.ts";
import { readSettings } from "./Settings.ts";
import "./index.css";

/** The route of the address, the settings of this device, and whether the screen is a phone's. */
const props = Effect.gen(function* () {
  const { route } = yield* Router.props(DashboardRoute);
  const settings = yield* readSettings;
  return { route, ...settings, initialPhone: matchMedia(PHONE).matches };
});

/** Local storage, or a store for this page alone when the browser refuses it. */
const DeviceStorage = KeyValueStore.layerStorage(() => localStorage).pipe(
  Layer.catchCause(() => KeyValueStore.layerMemory),
);

const root = document.getElementById("root");
if (root) {
  const Main = BrowserHost.mount(App, props, root).pipe(
    Layer.provide([
      BrowserRouter.layer({ routes: DashboardRoute }),
      FetchHttpClient.layer,
      DeviceStorage,
    ]),
  );
  Layer.launch(Main).pipe(Effect.runFork);
}
