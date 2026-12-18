import {
  customFieldsCreate,
  customFieldsDelete,
  customFieldsGet,
  customFieldsList,
  customFieldsUpdate,
  type CustomField as PolarCustomField,
  type CustomFieldCreate,
  type CustomFieldUpdate,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { collectAll, findOwned, jsonEqual } from "./internal/Owned.ts";
import {
  desiredMetadata,
  hasAlchemyMetadata,
  isAlchemyOwned,
  metadataChanged,
  userMetadata,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/** How the field renders on the checkout form. */
export interface CustomFieldForm {
  /** Label above the input; the field's name if omitted. */
  formLabel?: string;
  /** Help text under the input. */
  formHelpText?: string;
  /** Placeholder inside the input. */
  formPlaceholder?: string;
}

interface CustomFieldBaseProps {
  /**
   * Identifier of the field in checkout and order data (`custom_field_data`),
   * unique in the organization.
   */
  slug: string;
  /** Name of the field, shown in your dashboard. */
  name: string;
  /** How the field renders on the checkout form. */
  form?: CustomFieldForm;
  /**
   * User-defined metadata. Alchemy ownership keys are merged in
   * automatically.
   */
  metadata?: Record<string, string>;
}

export type CustomFieldProps =
  | (CustomFieldBaseProps & {
      type: "text";
      /** Render as a multi-line text area. */
      textarea?: boolean;
      /** Minimum length of the answer. */
      minLength?: number;
      /** Maximum length of the answer. */
      maxLength?: number;
    })
  | (CustomFieldBaseProps & {
      type: "number";
      /** Smallest accepted value. */
      ge?: number;
      /** Largest accepted value. */
      le?: number;
    })
  | (CustomFieldBaseProps & {
      type: "date";
      /** Earliest accepted date, as a Unix timestamp. */
      ge?: number;
      /** Latest accepted date, as a Unix timestamp. */
      le?: number;
    })
  | (CustomFieldBaseProps & {
      /** A checkbox; make it required on a product to force a consent. */
      type: "checkbox";
    })
  | (CustomFieldBaseProps & {
      type: "select";
      /** The choices, as stored `value` and shown `label`. */
      options: Array<{ value: string; label: string }>;
    });

/** The custom field types Polar supports. */
export type CustomFieldType = CustomFieldProps["type"];

export type CustomField = Resource<
  "Polar.CustomField",
  CustomFieldProps,
  {
    /** Polar custom field id. */
    id: string;
    /** The field type. */
    type: CustomFieldType;
    /** Identifier in checkout and order data. */
    slug: string;
    /** Name of the field. */
    name: string;
    /** The type's settings, as Polar reports them (snake_case). */
    properties: Record<string, unknown>;
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the field belongs to. */
    organizationId: string;
  },
  never,
  Providers,
  CustomFieldLookup
>;

/** Props for {@link CustomField.lookup}: find a field this stack doesn't manage. */
export interface CustomFieldLookup {
  /** Polar custom field id. */
  id: string;
}

/**
 * A Polar Custom Field — an extra question on the checkout form: text, a
 * number, a date, a checkbox, or a choice. Attach it to a {@link Product}
 * with the product's `attachedCustomFields` prop; answers arrive on the
 * checkout and order as `custom_field_data[slug]`.
 *
 * Changing `type` replaces the field; everything else updates in place.
 *
 * @see https://polar.sh/docs/features/custom-fields
 *
 * ### Collecting data at checkout
 * **Example:** A company name on every purchase
 * ```typescript
 * const company = yield* Polar.CustomField("Company", {
 *   type: "text",
 *   slug: "company",
 *   name: "Company",
 *   form: { formPlaceholder: "Acme Inc." },
 * });
 * const pro = yield* Polar.Product("Pro", {
 *   recurringInterval: "month",
 *   prices: [{ amountType: "fixed", priceAmount: 2000 }],
 *   attachedCustomFields: [{ customFieldId: company.id, required: true }],
 * });
 * ```
 *
 * **Example:** Team size as a choice
 * ```typescript
 * const size = yield* Polar.CustomField("TeamSize", {
 *   type: "select",
 *   slug: "team_size",
 *   name: "Team size",
 *   options: [
 *     { value: "1-10", label: "1–10" },
 *     { value: "11-50", label: "11–50" },
 *     { value: "51+", label: "51 or more" },
 *   ],
 * });
 * ```
 *
 * **Example:** A terms-of-service checkbox
 * ```typescript
 * const terms = yield* Polar.CustomField("Terms", {
 *   type: "checkbox",
 *   slug: "accept_terms",
 *   name: "Accept terms",
 *   form: { formLabel: "I accept the terms of service" },
 * });
 * ```
 *
 * @resource
 * @product Checkout
 */
export const CustomField = Resource<CustomField>("Polar.CustomField");

const propertiesOf = (news: CustomFieldProps): Record<string, unknown> => {
  const form = {
    ...(news.form?.formLabel !== undefined ? { form_label: news.form.formLabel } : {}),
    ...(news.form?.formHelpText !== undefined ? { form_help_text: news.form.formHelpText } : {}),
    ...(news.form?.formPlaceholder !== undefined
      ? { form_placeholder: news.form.formPlaceholder }
      : {}),
  };
  switch (news.type) {
    case "text":
      return {
        ...form,
        ...(news.textarea !== undefined ? { textarea: news.textarea } : {}),
        ...(news.minLength !== undefined ? { min_length: news.minLength } : {}),
        ...(news.maxLength !== undefined ? { max_length: news.maxLength } : {}),
      };
    case "number":
    case "date":
      return {
        ...form,
        ...(news.ge !== undefined ? { ge: news.ge } : {}),
        ...(news.le !== undefined ? { le: news.le } : {}),
      };
    case "checkbox":
      return form;
    case "select":
      return { ...form, options: news.options };
  }
};

const toAttrs = (field: PolarCustomField) => ({
  id: field.id,
  type: field.type as CustomFieldType,
  slug: field.slug,
  name: field.name,
  properties: { ...(field.properties as Record<string, unknown>) },
  metadata: userMetadata(field.metadata),
  organizationId: field.organization_id,
});

const getById = (id: string) =>
  customFieldsGet({ id }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(customFieldsList.items({ limit: 100 }), logicalId, instanceId);
});

export const CustomFieldProvider = () =>
  Provider.succeed(CustomField, {
    stables: ["id", "type", "organizationId"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (news.type !== olds.type) return { action: "replace" } as const;
      return undefined;
    }),

    lookup: Effect.fn(function* ({ id }) {
      const field = yield* getById(id);
      return field === undefined ? undefined : toAttrs(field);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const field = yield* observe(id, instanceId, output?.id);
      if (field === undefined) return undefined;
      const attrs = toAttrs(field);
      return (yield* hasAlchemyMetadata(id, field.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const fields = yield* collectAll(customFieldsList.items({ limit: 100 }));
      return fields.filter((field) => isAlchemyOwned(field.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const properties = propertiesOf(news);
      const body = { type: news.type, slug: news.slug, name: news.name, properties, metadata };

      const field = yield* observe(id, instanceId, output?.id);
      if (field === undefined) {
        return toAttrs(yield* customFieldsCreate({ body: body as CustomFieldCreate }));
      }

      const observedProperties = field.properties as Record<string, unknown>;
      const changed =
        field.slug !== news.slug ||
        field.name !== news.name ||
        !Object.entries(properties).every(([key, value]) =>
          jsonEqual(observedProperties[key], value),
        ) ||
        metadataChanged(field.metadata, metadata);
      if (!changed) return toAttrs(field);
      return toAttrs(yield* customFieldsUpdate({ id: field.id, body: body as CustomFieldUpdate }));
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* customFieldsDelete({ id: output.id }).pipe(
        Effect.catchTag("NotFound", () => Effect.void),
      );
    }),
  });
