import * as Daytona from "@alchemy.run/daytona";
import { NodeImage } from "../bindings/resources.ts";

/**
 * The sandbox the processes host drives through `ConnectSandbox`. It runs the
 * Node image so routes can start a `node` server and a JavaScript session.
 */
export const ProcTarget = Daytona.Sandbox("ProcTarget", { image: NodeImage });

/** The TCP port the ports route serves on inside `ProcTarget`. */
export const ServerPort = 4123;
