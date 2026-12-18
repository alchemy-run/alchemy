// A route that answers with a file which another resource makes during the deploy.
import * as Convex from "@alchemy.run/convex/Server";
import { httpActionGeneric, httpRouter } from "convex/server";

// The file exists only in the build, so the stack cannot load it: a request imports it.
const made = (): Promise<{ manifest: string }> =>
  // @ts-expect-error the file exists only in the build
  import("./generated/manifest.js");

const router = httpRouter();
router.route({
  path: "/",
  method: "GET",
  handler: httpActionGeneric(async () => new Response((await made()).manifest)),
});

export const Site = Convex.http(router, { main: import.meta.url });
