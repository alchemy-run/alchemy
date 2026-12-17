import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Schema from "effect/Schema";

export const SearchNotesEndpoint = HttpApiEndpoint.get("search", "/notes", {
  query: Schema.Struct({ text: Schema.String }),
  success: Schema.Array(Schema.String),
});

export const NotesGroup = HttpApiGroup.make("notes").add(SearchNotesEndpoint);

export class Api extends HttpApi.make("Api").add(NotesGroup) {}
