import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { NodeImage } from "../bindings/resources.ts";

/**
 * The stack-owned sandbox the handle suite reaches through `ConnectSandbox`.
 * It runs `node` so a route can start a server for preview URLs, and its
 * timeout outlasts the suite so it isn't paused mid-run.
 */
export const HandleTarget = DaytonaV2.Sandbox("HandleTarget", {
  image: NodeImage,
  persistent: true,
  lifecyclePolicy: { timeout: "1 hour", onTimeout: "stop" },
});

/** The port the preview scenario serves on inside `HandleTarget`. */
export const PREVIEW_PORT = 3123;
