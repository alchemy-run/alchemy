/**
 * The storage benchmark's one route, served by each platform's front over
 * the CRM model (`storage-model.ts`):
 *
 * `/write/:record/:id?n=&size=` sends `n` commands to one record, each with
 * `size` characters of text, one after another, and waits for the record's
 * view or projection to have them. `{ version }`.
 */
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  Contact,
  ContactCard,
  EditContact,
  Lead,
  Message,
  MessageArchive,
  Note,
  ReceiveMessage,
  UpdateLead,
  WriteNote,
} from "./storage-model.ts";

export const app = Effect.gen(function* () {
  const notes = yield* Note;
  const contacts = yield* Contact;
  const cards = yield* ContactCard;
  const messages = yield* Message;
  const archive = yield* MessageArchive.Progress;
  const leads = yield* Lead;
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://localhost");
    const [, action, record, id = ""] = url.pathname.split("/");
    if (action !== "write") return HttpServerResponse.text("ok");
    const n = Number(url.searchParams.get("n") ?? "1");
    const size = Number(url.searchParams.get("size") ?? "100");
    let version = 0;
    for (let index = 0; index < n; index++) {
      const body = `${index}`.padEnd(size, "lorem ipsum dolor sit amet ");
      switch (record) {
        case "note":
          ({ version } = yield* notes.send(new WriteNote({ id, body })));
          break;
        case "contact": {
          const receipt = yield* contacts.send(new EditContact({ id, body }));
          version = receipt.version;
          yield* cards.get(Contact.ref(id), { atLeast: receipt });
          break;
        }
        case "message": {
          const receipt = yield* messages.send(new ReceiveMessage({ id, body }));
          version = receipt.version;
          yield* archive.caughtUp(receipt);
          break;
        }
        case "lead":
          ({ version } = yield* leads.send(new UpdateLead({ id, body })));
          break;
        default:
          return HttpServerResponse.text("Not Found", { status: 404 });
      }
    }
    return yield* HttpServerResponse.json({ version });
  }).pipe(Effect.orDie);
});
