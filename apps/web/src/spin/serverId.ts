/**
 * Whether an id has the form that T3 Code's server makes its own in, once: a UUID. Framed by Spinbox, an
 * environment is a workspace's server, so it has such an id, and no key made of an id and a word is one.
 */
export const isServerId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
