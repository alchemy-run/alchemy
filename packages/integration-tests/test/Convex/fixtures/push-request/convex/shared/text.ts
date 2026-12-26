// Two modules import this file, so the bundler puts its code in a shared chunk.
export const shout = (text: string): string => `${text.toUpperCase()}!`;
