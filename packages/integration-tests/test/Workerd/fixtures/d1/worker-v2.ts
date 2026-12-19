import * as Workerd from "@alchemy.run/workerd";
import { routes } from "./routes.ts";

/** The catalog's database, with the migrations of a later deploy: one file more. */
export const Catalog = Workerd.D1.Database("Catalog", {
  migrations: "test/Workerd/fixtures/d1/migrations-v2",
});

export default class CatalogWorker extends Workerd.Worker<CatalogWorker>()(
  "CatalogWorker",
  { main: import.meta.url },
  routes(Catalog),
) {}
