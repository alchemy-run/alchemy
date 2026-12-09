// The entry module of an app without a `convex/` folder, whose action runs in
// Node.js and binds an SQS queue: the `effect-bindings` fixture's declaration
// and Layer.
export { Publish } from "../../effect-bindings/src/outbox.ts";
export { OutboxLive as default } from "../../effect-bindings/src/outbox.live.ts";
