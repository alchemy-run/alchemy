import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    channel: Schema.String,
    body: Schema.String,
  }),
).index("by_channel", ["channel"]);
