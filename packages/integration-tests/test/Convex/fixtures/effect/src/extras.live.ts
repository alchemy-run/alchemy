import * as Convex from "@alchemy.run/convex/Server";
import { anyApi } from "convex/server";
import type { GenericId } from "convex/values";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  AddAndCount,
  AddNote,
  CallPlain,
  DeleteFile,
  FileInfo,
  FirstTwo,
  Later,
  NearestNote,
  Notes,
  ReadText,
  ScheduledState,
  ScheduleThenCancel,
  SearchNotes,
  Sign,
  StoreText,
  Tick,
  TickCount,
  UploadUrl,
  WhoRuns,
} from "./extras.ts";

type FileId = Convex.Storage.FileId;

export const ExtrasLive = Layer.mergeAll(
  Layer.succeed(
    AddNote,
    Effect.fn(function* (note) {
      return yield* Notes.insert(note);
    }),
  ),
  Layer.succeed(
    SearchNotes,
    Effect.fn(function* ({ text }) {
      const found = yield* Notes.query((q) =>
        q.withSearchIndex("search_text", (s) => s.search("text", text)),
      ).collect;
      return found.map((note) => note.text);
    }),
  ),
  Layer.succeed(
    NearestNote,
    Effect.fn(function* ({ embedding }) {
      const [nearest] = yield* Notes.vectorSearch("by_embedding", {
        vector: [...embedding],
        limit: 1,
      });
      return nearest?._id ?? "";
    }),
  ),
  Layer.succeed(
    FirstTwo,
    Effect.fn(function* () {
      const notes = yield* Stream.runCollect(Stream.take(Notes.query().stream, 2));
      return notes.map((note) => note.text);
    }),
  ),
  Layer.succeed(
    AddAndCount,
    Effect.fn(function* ({ text }) {
      yield* Convex.run(AddNote, { text, embedding: [0, 0] });
      return (yield* Convex.run(SearchNotes, { text })).length;
    }),
  ),
  Layer.succeed(
    ScheduleThenCancel,
    Effect.fn(function* () {
      const id = yield* Convex.schedule(Later, {}, { after: "1 hour" });
      yield* Convex.cancel(id);
      return id;
    }),
  ),
  Layer.succeed(
    ScheduledState,
    Effect.fn(function* ({ id }) {
      const scheduled = yield* Convex.Meta.scheduledFunction(
        id as GenericId<"_scheduled_functions">,
      );
      return Option.match(scheduled, { onNone: () => "gone", onSome: (row) => row.state.kind });
    }),
  ),
  Layer.succeed(
    Later,
    Effect.fn(function* () {}),
  ),
  Layer.succeed(
    CallPlain,
    Effect.fn(function* () {
      return (yield* Convex.runQuery(anyApi.plain!.hello!, {})) as string;
    }),
  ),
  Layer.succeed(
    WhoRuns,
    Effect.fn(function* () {
      return (yield* Convex.Meta.functionMetadata).name;
    }),
  ),
  Layer.succeed(
    UploadUrl,
    Effect.fn(function* () {
      return yield* Convex.Storage.generateUploadUrl;
    }),
  ),
  Layer.succeed(
    FileInfo,
    Effect.fn(function* ({ id }) {
      const url = yield* Convex.Storage.getUrl(id as FileId);
      const stored = yield* Convex.Storage.metadata(id as FileId);
      return {
        url: Option.getOrNull(url),
        size: Option.getOrNull(Option.map(stored, (file) => file.size)),
      };
    }),
  ),
  Layer.succeed(
    DeleteFile,
    Effect.fn(function* ({ id }) {
      yield* Convex.Storage.deleteFile(id as FileId);
    }),
  ),
  Layer.succeed(
    StoreText,
    Effect.fn(function* ({ text }) {
      return yield* Convex.Storage.store(new Blob([text], { type: "text/plain" }));
    }),
  ),
  Layer.succeed(
    ReadText,
    Effect.fn(function* ({ id }) {
      const blob = yield* Convex.Storage.get(id as FileId);
      if (Option.isNone(blob)) return null;
      return yield* Effect.promise(() => blob.value.text());
    }),
  ),
  Layer.succeed(
    Tick,
    Effect.fn(function* () {
      yield* Notes.insert({ text: "tick", embedding: [0, 0] });
    }),
  ),
  Layer.succeed(
    TickCount,
    Effect.fn(function* () {
      const notes = yield* Notes.query().collect;
      return notes.filter((note) => note.text === "tick").length;
    }),
  ),
  Layer.succeed(
    Sign,
    Effect.fn(function* () {
      return yield* Convex.signJwt({
        claims: { sub: "user-1", aud: "tests" },
        expiresInSeconds: 60,
      });
    }),
  ),
);
