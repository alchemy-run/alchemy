import type * as runtime from "@cloudflare/workers-types";
import * as emailSending from "@distilled.cloud/cloudflare/email-sending";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { Send, SendEmailError, type SendClient, type SendEmailMessage } from "./Send.ts";
import type { SendEmail } from "./SendEmail.ts";

/** An address as the Email Sending API takes it: a string, or `{ address, name }`. */
const toApiAddress = (
  address: string | runtime.EmailAddress,
): emailSending.SendEmailSendingMailbox =>
  typeof address === "string" ? address : { address: address.email, name: address.name };

const toBase64 = (content: string | ArrayBuffer | ArrayBufferView) => {
  const bytes =
    typeof content === "string"
      ? new TextEncoder().encode(content)
      : content instanceof ArrayBuffer
        ? new Uint8Array(content)
        : new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

/** The builder-form message as the Email Sending API's request body. */
const toApiMessage = (
  message: SendEmailMessage,
): Omit<emailSending.SendEmailSendingRequest, "accountId"> => ({
  from: toApiAddress(message.from),
  to: message.to,
  subject: message.subject,
  replyTo: message.replyTo === undefined ? undefined : toApiAddress(message.replyTo),
  cc: message.cc,
  bcc: message.bcc,
  headers: message.headers,
  text: message.text,
  html: message.html,
  attachments: message.attachments?.map((attachment) => ({
    content: toBase64(attachment.content),
    disposition: attachment.disposition,
    filename: attachment.filename,
    type: attachment.type,
    ...("contentId" in attachment ? { contentId: attachment.contentId } : {}),
  })),
});

/**
 * Implementation of {@link Send} over the Email Sending REST API, usable from
 * any host. The host gets one account API token granted
 * `Email Sending Write`, the permission group that sends mail.
 *
 * `send` works as over the native binding. The sending domain must be set up
 * for Email Sending, and the binding's `allowed*` lists aren't enforced: the
 * API has no such restriction. `raw` and `sendRaw` need the native
 * `EmailMessage` handle; over HTTP, `raw` dies and `sendRaw` fails. Inside a
 * Worker, prefer `SendBinding`, which needs no token.
 *
 * @layer
 * @provides Cloudflare.Email.SendEmail
 * @product Email
 * @category Email
 */
export const SendHttp = Layer.effect(
  Send,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("EmailSending", "Email Sending Write");
    return Effect.fn(function* (_sender: SendEmail) {
      const { authorize, accountId } = yield* makeAuth();
      return {
        raw: Effect.die(
          new SendEmailError({ message: "Email.SendHttp has no native SendEmail handle." }),
        ),
        send: (message: SendEmailMessage) =>
          authorize(
            Effect.gen(function* () {
              const sent = yield* emailSending.sendEmailSending({
                accountId: yield* accountId,
                ...toApiMessage(message),
              });
              return { messageId: sent.messageId } satisfies runtime.EmailSendResult;
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new SendEmailError({
                  message:
                    typeof cause === "object" && cause !== null && "message" in cause
                      ? String(cause.message)
                      : "Email Sending request failed",
                  cause,
                }),
            ),
          ),
        sendRaw: () =>
          Effect.fail(
            new SendEmailError({
              message:
                "Email.SendHttp can't read a native EmailMessage's MIME content; use `send`, or SendBinding inside a Worker.",
            }),
          ),
      } satisfies SendClient;
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
