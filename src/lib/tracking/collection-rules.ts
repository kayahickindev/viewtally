// The pure rules of collections, shared by the browser and the server.

type Named = { id: string; name: string };

const NAME = /^[A-Za-z0-9_-](?:[A-Za-z0-9 _-]*[A-Za-z0-9_-])?$/;

export const NAME_RULE =
  "Collection names can only contain letters, numbers, spaces, hyphens, and underscores.";

export type NameCheck = { ok: true; name: string } | { ok: false; error: string | null };

/**
 * The create page's and Rename's check: letters, numbers, spaces, hyphens and
 * underscores, and free among live collections (ignoring case). Sub-collection
 * names with "/" are unused by the app and refused. An empty name is
 * not an error yet, only not ready.
 */
export function checkCollectionName(
  raw: string,
  existing: readonly Named[],
  selfId?: string,
): NameCheck {
  const name = raw.trim();
  if (!name) return { ok: false, error: null };
  if (!NAME.test(name)) return { ok: false, error: NAME_RULE };
  const taken = existing.some(
    (c) => c.id !== selfId && c.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) return { ok: false, error: `"${name}" already exists.` };
  return { ok: true, name };
}
