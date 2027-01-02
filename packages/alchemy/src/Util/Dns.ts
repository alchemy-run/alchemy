/**
 * A DNS name in canonical form: lowercase, without a trailing dot. DNS names
 * compare case-insensitively, and cloud APIs differ on whether they write the
 * root dot, so compare and store names in this form.
 */
export const normalizeDnsName = (name: string): string => name.replace(/\.+$/, "").toLowerCase();
