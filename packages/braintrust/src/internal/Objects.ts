/** Braintrust returns an unset object field as `null` or `{}`. */
export const isEmpty = (value: object | null | undefined) =>
  value == null || Object.keys(value).length === 0;
