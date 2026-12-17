import * as Convex from "@alchemy.run/convex/Server";
import * as Schema from "effect/Schema";

export const Notes = Convex.Table(
  "notes",
  Schema.Struct({ text: Schema.String, embedding: Schema.Array(Schema.Number) }),
  (table) =>
    table
      .searchIndex("search_text", { searchField: "text" })
      .vectorIndex("by_embedding", { vectorField: "embedding", dimensions: 2 }),
);

export class AddNote extends Convex.Mutation<AddNote>()("extras:addNote", {
  args: Schema.Struct({ text: Schema.String, embedding: Schema.Array(Schema.Number) }),
  returns: Notes.Id,
}) {}

export class SearchNotes extends Convex.Query<SearchNotes>()("extras:searchNotes", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.Array(Schema.String),
}) {}

export class NearestNote extends Convex.Action<NearestNote>()("extras:nearestNote", {
  args: Schema.Struct({ embedding: Schema.Array(Schema.Number) }),
  returns: Schema.String,
}) {}

export class FirstTwo extends Convex.Query<FirstTwo>()("extras:firstTwo", {
  args: Schema.Struct({}),
  returns: Schema.Array(Schema.String),
}) {}

/** Adds a note, then counts notes with a query, both through `Convex.run`. */
export class AddAndCount extends Convex.Mutation<AddAndCount>()("extras:addAndCount", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.Number,
}) {}

export class ScheduleThenCancel extends Convex.Mutation<ScheduleThenCancel>()(
  "extras:scheduleThenCancel",
  { args: Schema.Struct({}), returns: Schema.String },
) {}

export class ScheduledState extends Convex.Query<ScheduledState>()("extras:scheduledState", {
  args: Schema.Struct({ id: Schema.String }),
  returns: Schema.String,
}) {}

export class Later extends Convex.Mutation<Later>()("extras:later", {
  args: Schema.Struct({}),
  internal: true,
}) {}

export class CallPlain extends Convex.Query<CallPlain>()("extras:callPlain", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

export class WhoRuns extends Convex.Query<WhoRuns>()("extras:whoRuns", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

export class UploadUrl extends Convex.Mutation<UploadUrl>()("extras:uploadUrl", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

export class FileInfo extends Convex.Query<FileInfo>()("extras:fileInfo", {
  args: Schema.Struct({ id: Schema.String }),
  returns: Schema.Struct({ url: Schema.NullOr(Schema.String), size: Schema.NullOr(Schema.Number) }),
}) {}

export class DeleteFile extends Convex.Mutation<DeleteFile>()("extras:deleteFile", {
  args: Schema.Struct({ id: Schema.String }),
}) {}

export class StoreText extends Convex.Action<StoreText>()("extras:storeText", {
  args: Schema.Struct({ text: Schema.String }),
  returns: Schema.String,
}) {}

export class ReadText extends Convex.Action<ReadText>()("extras:readText", {
  args: Schema.Struct({ id: Schema.String }),
  returns: Schema.NullOr(Schema.String),
}) {}

export class Sign extends Convex.Mutation<Sign>()("extras:sign", {
  args: Schema.Struct({}),
  returns: Schema.String,
}) {}

/** Runs on a cron: writes a "tick" note. */
export class Tick extends Convex.Mutation<Tick>()("extras:tick", {
  args: Schema.Struct({}),
  internal: true,
}) {}

export class TickCount extends Convex.Query<TickCount>()("extras:tickCount", {
  args: Schema.Struct({}),
  returns: Schema.Number,
}) {}
