// Effect functions that ask Convex Auth who is signed in.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Auth } from "./auth.ts";
import { Notes } from "./users.ts";

class SignedOut extends Schema.TaggedError<SignedOut>()("SignedOut", {}) {}

const currentUser = Effect.gen(function* () {
  // The token names a session, which Convex Auth ends on sign-out.
  const identity = yield* Convex.identity;
  const session = Option.isNone(identity)
    ? null
    : yield* Convex.callQuery(Auth.api.public.getSession, { sessionId: identity.value.subject });
  if (session === null) return yield* new SignedOut();
  return yield* Schema.decodeUnknownEffect(Convex.Id("users"))(session.userId).pipe(Effect.orDie);
});

class AddNote extends Convex.Mutation<AddNote>()("notes:add", {
  args: Schema.Struct({ body: Schema.String }),
  error: SignedOut,
}) {}

class ListNotes extends Convex.Query<ListNotes>()("notes:list", {
  args: Schema.Struct({}),
  returns: Schema.Array(Schema.String),
  error: SignedOut,
}) {}

const NotesLive = Layer.mergeAll(
  Layer.succeed(
    AddNote,
    Effect.fn(function* ({ body }) {
      const owner = yield* currentUser;
      yield* Notes.insert({ owner, body });
    }),
  ),
  Layer.succeed(
    ListNotes,
    Effect.fn(function* () {
      const owner = yield* currentUser;
      const notes = yield* Notes.query((q) => q.withIndex("by_owner", (r) => r.eq("owner", owner)))
        .collect;
      return notes.map((note) => note.body);
    }),
  ),
);

const here = { main: import.meta.url };
export const addNote = Convex.serve(AddNote, here, NotesLive);
export const listNotes = Convex.serve(ListNotes, here, NotesLive);
