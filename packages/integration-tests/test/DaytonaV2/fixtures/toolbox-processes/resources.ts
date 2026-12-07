import * as DaytonaV2 from "@alchemy.run/daytona/v2";
import { NodeImage } from "../bindings/resources.ts";

/**
 * The sandbox the processes host drives through `ConnectSandbox`. It runs the
 * Node image so routes can start a `node` server and a JavaScript session.
 */
export const ProcTarget = DaytonaV2.Sandbox("ProcTarget", { image: NodeImage });

/** The TCP port the ports route serves on inside `ProcTarget`. */
export const ServerPort = 4123;
