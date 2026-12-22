/**
 * `name` as part of a Worker binding's name, different for each name: core's
 * `sanitizeKey` would give `team-a` and `team_a` one binding.
 */
export const bindingKey = (name: string) =>
  name.replace(/[^a-zA-Z0-9]/gu, (char) => `_${char.codePointAt(0)!.toString(16)}_`);
