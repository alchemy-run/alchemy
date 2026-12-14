/**
 * An ontology in DataHub: its classes and properties are the terms of a
 * business glossary there.
 *
 * ```typescript
 * import * as OntologyDataHub from "@alchemy.run/ontology/DataHub";
 * ```
 *
 * @module
 */
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { termOf } from "./Expression.ts";
import { describe } from "./Manchester.ts";
import type { Terms } from "./Vocabulary.ts";

/** DataHub could not be reached, or refused a call. */
export class DataHubError extends Data.TaggedError("DataHubError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** A name as part of a DataHub urn: letters, digits, and what joins them. */
const urnPart = (name: string): string => name.replaceAll(/[^A-Za-z0-9_.-]/g, "_");

/**
 * Publish an ontology to DataHub's business glossary: a term group named
 * after the ontology, and in it a term for each class and property. A
 * term's definition is the term's own `description`, followed by the
 * definition as `Ontology.describe` writes it, so whoever searches DataHub
 * reads what the code means.
 *
 * Each term has a urn made from the ontology's name and its own, so
 * running it again writes the same terms. A term taken out of the ontology
 * is deleted.
 *
 * It speaks the REST API of DataHub's metadata service: the open-source
 * server, or DataHub Cloud.
 *
 * **Example:** Publish the bank's definitions
 * ```typescript
 * yield* OntologyDataHub.publish(BankOntology, {
 *   url: "https://datahub.internal:8080",
 *   token: Config.Redacted("DATAHUB_TOKEN"),
 *   description: "What the bank's words mean.",
 * });
 * ```
 */
export const publish = Effect.fn(function* (
  ontology: Terms,
  options: {
    /** The metadata service's address, such as `https://datahub.internal:8080`. */
    readonly url: string;
    /** A personal access token, where the service asks for one. */
    readonly token?: string | Redacted.Redacted<string>;
    /** What the glossary covers. */
    readonly description?: string;
  },
) {
  const client = yield* HttpClient.HttpClient;
  const { name, namespace, classes, properties } = termOf(ontology);
  const base = options.url.replace(/\/+$/, "");
  const token =
    options.token !== undefined && Redacted.isRedacted(options.token)
      ? Redacted.value(options.token)
      : options.token;

  const call = Effect.fn(function* (what: string, request: HttpClientRequest.HttpClientRequest) {
    const refused = (cause: unknown, detail?: string) =>
      new DataHubError({
        message: `DataHub refused to ${what}${detail ? `: ${detail}` : "."}`,
        cause,
      });
    const response = yield* client
      .execute(token === undefined ? request : HttpClientRequest.bearerToken(request, token))
      .pipe(Effect.mapError((cause) => refused(cause)));
    const text = yield* response.text.pipe(Effect.mapError((cause) => refused(cause)));
    if (response.status < 200 || response.status >= 300) {
      return yield* refused(text, `status ${response.status}: ${text.slice(0, 500)}`);
    }
    return text;
  });

  const group = `urn:li:glossaryNode:${urnPart(name)}`;
  const urnOf = (term: string) => `urn:li:glossaryTerm:${urnPart(name)}.${urnPart(term)}`;

  /** Write one aspect of one entity. */
  const write = (entityType: string, urn: string, aspectName: string, aspect: unknown) =>
    call(
      `write ${urn}`,
      HttpClientRequest.post(`${base}/aspects`).pipe(
        HttpClientRequest.setUrlParams({ action: "ingestProposal" }),
        HttpClientRequest.setHeaders({ "X-RestLi-Protocol-Version": "2.0.0" }),
        HttpClientRequest.bodyJsonUnsafe({
          proposal: {
            entityType,
            entityUrn: urn,
            changeType: "UPSERT",
            aspectName,
            aspect: { contentType: "application/json", value: JSON.stringify(aspect) },
          },
          // The term is there to read when the call returns.
          async: "false",
        }),
      ),
    );

  yield* write("glossaryNode", group, "glossaryNodeInfo", {
    name,
    definition: options.description ?? `The ontology ${name} (${namespace}).`,
  });

  const terms: Record<string, string> = {};
  for (const term of [...classes.values(), ...properties.values()]) {
    const urn = urnOf(term.name);
    terms[term.name] = urn;
    yield* write("glossaryTerm", urn, "glossaryTermInfo", {
      name: term.name,
      definition: [term.annotations.description, describe(term)]
        .filter((part) => part !== undefined)
        .join("\n\n"),
      termSource: "INTERNAL",
      sourceRef: "alchemy",
      sourceUrl: `${namespace}${term.name}`,
      parentNode: group,
    });
  }

  // The terms of this ontology that it no longer mentions are deleted.
  const prefix = `urn:li:glossaryTerm:${urnPart(name)}.`;
  const listed = yield* call(
    "list the glossary's terms",
    HttpClientRequest.get(`${base}/openapi/v3/entity/glossaryterm`).pipe(
      HttpClientRequest.setUrlParams({ count: "1000", aspects: "glossaryTermKey" }),
    ),
  );
  const known = yield* Effect.try({
    try: () =>
      (
        (JSON.parse(listed) as { readonly entities?: ReadonlyArray<{ readonly urn: string }> })
          .entities ?? []
      ).map((entity) => entity.urn),
    catch: (cause) =>
      new DataHubError({ message: "DataHub listed its terms as what is not JSON.", cause }),
  });
  const wanted = new Set(Object.values(terms));
  const removed = known.filter((urn) => urn.startsWith(prefix) && !wanted.has(urn));
  for (const urn of removed) {
    yield* call(
      `delete ${urn}`,
      HttpClientRequest.delete(`${base}/openapi/v3/entity/glossaryterm/${encodeURIComponent(urn)}`),
    );
  }
  return { group, terms, removed };
});
