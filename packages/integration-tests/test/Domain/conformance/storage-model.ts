/**
 * The model the storage benchmark runs on (`storage.ts`): a small CRM, whose
 * records carry real text. Each aggregate differs only in what its events
 * feed, as every consumer keyed by a record is one more place that keeps
 * something for it:
 *
 * - `Note`: nothing;
 * - `Contact`: a view of the contact;
 * - `Message`: a projection to a store outside the model, one key per message;
 * - `Lead`: a policy.
 */
import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

const text = { body: Schema.String };
const state = { state: Schema.Struct(text), initial: { body: "" } } as const;
const input = { id: Schema.String, ...text };
const latest = (_: { readonly body: string }, event: { readonly body: string }) => ({
  body: event.body,
});

export class NoteWritten extends Domain.Event("NoteWritten", text) {}
export class WriteNote extends Domain.Command("WriteNote", { input, events: [NoteWritten] }) {}
export class Note extends Domain.Aggregate("Note", {
  id: Schema.String,
  ...state,
  commands: [WriteNote],
  keyOf: (command) => command.id,
  decide: { WriteNote: (_, { body }) => [new NoteWritten({ body })] },
  evolve: { NoteWritten: latest },
}) {}

export class ContactEdited extends Domain.Event("ContactEdited", text) {}
export class EditContact extends Domain.Command("EditContact", {
  input,
  events: [ContactEdited],
}) {}
export class Contact extends Domain.Aggregate("Contact", {
  id: Schema.String,
  ...state,
  commands: [EditContact],
  keyOf: (command) => command.id,
  decide: { EditContact: (_, { body }) => [new ContactEdited({ body })] },
  evolve: { ContactEdited: latest },
}) {}
export class ContactCard extends Domain.View("ContactCard", {
  from: [Contact],
  key: Contact,
  ...state,
  evolve: { ContactEdited: latest },
}) {}

export class MessageReceived extends Domain.Event("MessageReceived", text) {}
export class ReceiveMessage extends Domain.Command("ReceiveMessage", {
  input,
  events: [MessageReceived],
}) {}
export class Message extends Domain.Aggregate("Message", {
  id: Schema.String,
  ...state,
  commands: [ReceiveMessage],
  keyOf: (command) => command.id,
  decide: { ReceiveMessage: (_, { body }) => [new MessageReceived({ body })] },
  evolve: { MessageReceived: latest },
}) {}
/** Writes each message to a store outside the model: here, one that keeps nothing. */
export class MessageArchive extends Domain.Projection("MessageArchive", {
  from: [Message],
  key: Message,
  on: [MessageReceived],
}) {}
export const MessageArchiveLive = MessageArchive.toLayer(Effect.succeed(() => Effect.void));

export class LeadUpdated extends Domain.Event("LeadUpdated", text) {}
export class UpdateLead extends Domain.Command("UpdateLead", { input, events: [LeadUpdated] }) {}
export class Lead extends Domain.Aggregate("Lead", {
  id: Schema.String,
  ...state,
  commands: [UpdateLead],
  keyOf: (command) => command.id,
  decide: { UpdateLead: (_, { body }) => [new LeadUpdated({ body })] },
  evolve: { LeadUpdated: latest },
}) {}
/** Reacts to every update, and does nothing. */
export class LeadAlert extends Domain.Policy("LeadAlert", { from: Lead, on: [LeadUpdated] }) {}
export const LeadAlertLive = LeadAlert.toLayer(Effect.succeed(() => Effect.void));

export class Crm extends Domain.Model("Crm", {
  aggregates: [Note, Contact, Message, Lead],
  views: [ContactCard],
  projections: [MessageArchive],
  policies: [LeadAlert],
}) {}

export const CrmLive = Crm.layer(Layer.mergeAll(MessageArchiveLive, LeadAlertLive));
