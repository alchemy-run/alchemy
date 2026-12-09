import { RegisteredNodeFunction } from "@confect/server/node";
import groupLayer from "../../outbox.impl";
import nodeActionDependencies from "../../dependencies.nodeAction";

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default RegisteredNodeFunction.buildForGroup<typeof import("../../outbox.spec")["default"]>(groupLayer, { nodeAction: nodeActionDependencies });
