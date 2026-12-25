import { GalleryCacheEntry, NS_GALLERY, NS_NL, NlCacheEntry } from "./types";

export const DETAIL_FRESH_TTL_MS = 10_000;
export const MAX_GALLERY_CACHE = 40;
export const MAX_GALLERY_CACHE_BYTES = 512 * 1024;
export const MAX_NL_CACHE = 120;
const MAX_CACHED_COMMENTS = 50;
const CAS_MAX_ATTEMPTS = 3;

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function compactGalleryEntry(entry: GalleryCacheEntry, now: number): GalleryCacheEntry {
  const next: GalleryCacheEntry = { ...entry };
  if (
    next.freshDetail !== undefined &&
    (typeof next.freshDetailAt !== "number" || now - next.freshDetailAt >= DETAIL_FRESH_TTL_MS)
  ) {
    delete next.freshDetail;
    delete next.freshDetailAt;
  }
  if (Array.isArray(next.comments) && next.comments.length > MAX_CACHED_COMMENTS) {
    next.comments = next.comments.slice(0, MAX_CACHED_COMMENTS);
    next.hasMoreComments = true;
  }
  if (Array.isArray(next.mpvItems)) {
    next.mpvItems = next.mpvItems.map((item) => ({ n: "", k: item.k }));
  }
  return next;
}

function isConflictError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "storage.conflict");
}

function isQuotaOrStorageError(err: unknown): boolean {
  const code = err && typeof err === "object" ? (err as { code?: string }).code : undefined;
  return typeof code === "string" && code.startsWith("storage.");
}

function computeEvictionKeys(
  values: Record<string, unknown>,
  keepKey: string,
  maxEntries: number,
): string[] {
  const keys = Object.keys(values).filter((k) => k !== keepKey);
  const allowedOthers = Math.max(0, maxEntries - 1);
  if (keys.length <= allowedOthers) return [];
  keys.sort((a, b) => {
    const ta = typeof (values[a] as { updatedAt?: number } | undefined)?.updatedAt === "number"
      ? (values[a] as { updatedAt: number }).updatedAt
      : 0;
    const tb = typeof (values[b] as { updatedAt?: number } | undefined)?.updatedAt === "number"
      ? (values[b] as { updatedAt: number }).updatedAt
      : 0;
    return ta - tb;
  });
  return keys.slice(0, keys.length - allowedOthers);
}

export function galleryCacheKey(origin: string, gid: string, token: string): string {
  const host = origin.replace(/^https:\/\//i, "").toLowerCase();
  return `${host}:${gid}:${token}`;
}

export async function readGalleryCache(key: string): Promise<GalleryCacheEntry | null> {
  try {
    const snap = await flare.storage.open(NS_GALLERY).read([key]);
    const raw = snap.values[key] as unknown as GalleryCacheEntry | undefined;
    if (!raw || typeof raw !== "object") return null;
    return raw;
  } catch {
    return null;
  }
}

export async function upsertGalleryCache(
  key: string,
  updater: (prev: GalleryCacheEntry | null) => GalleryCacheEntry,
): Promise<void> {
  const store = flare.storage.open(NS_GALLERY);
  for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
    try {
      const snap = await store.read();
      const now = Date.now();
      const prev = (snap.values[key] as unknown as GalleryCacheEntry | undefined) ?? null;
      const rawNext = updater(prev);
      const entry = compactGalleryEntry(
        {
          ...rawNext,
          updatedAt: typeof rawNext.updatedAt === "number" && Number.isFinite(rawNext.updatedAt) ? rawNext.updatedAt : now,
        },
        now,
      );

      const allValues = snap.values as Record<string, unknown>;
      const removeSet = new Set<string>(computeEvictionKeys(allValues, key, MAX_GALLERY_CACHE));
      const setMap: Record<string, JsonValue> = { [key]: entry as unknown as JsonValue };

      // Prune expired freshDetail from remaining cached entries & compute byte budget.
      const remainingEntries: { k: string; updatedAt: number; bytes: number }[] = [];
      let totalBytes = utf8ByteLength(JSON.stringify(entry)) + utf8ByteLength(key) + 16;

      for (const existingKey of Object.keys(allValues)) {
        if (existingKey === key || removeSet.has(existingKey)) continue;
        const existing = allValues[existingKey] as unknown as GalleryCacheEntry | undefined;
        if (!existing || typeof existing !== "object") {
          removeSet.add(existingKey);
          continue;
        }
        const hadExpiredFresh =
          existing.freshDetail !== undefined &&
          (typeof existing.freshDetailAt !== "number" || now - existing.freshDetailAt >= DETAIL_FRESH_TTL_MS);
        const compacted = hadExpiredFresh ? compactGalleryEntry(existing, now) : existing;
        const size = utf8ByteLength(JSON.stringify(compacted)) + utf8ByteLength(existingKey) + 16;
        if (hadExpiredFresh) {
          setMap[existingKey] = compacted as unknown as JsonValue;
        }
        totalBytes += size;
        remainingEntries.push({
          k: existingKey,
          updatedAt: typeof compacted.updatedAt === "number" ? compacted.updatedAt : 0,
          bytes: size,
        });
      }

      // Enforce total byte budget by evicting oldest LRU entries first
      if (totalBytes > MAX_GALLERY_CACHE_BYTES) {
        remainingEntries.sort((a, b) => a.updatedAt - b.updatedAt);
        for (const item of remainingEntries) {
          if (totalBytes <= MAX_GALLERY_CACHE_BYTES) break;
          removeSet.add(item.k);
          delete setMap[item.k];
          totalBytes -= item.bytes;
        }
      }

      const remove = Array.from(removeSet);
      await store.write(
        remove.length ? { set: setMap, remove } : { set: setMap },
        { expectedRevision: snap.revision },
      );
      return;
    } catch (err) {
      if (isConflictError(err) && attempt + 1 < CAS_MAX_ATTEMPTS) continue;
      if (isQuotaOrStorageError(err)) return;
      return;
    }
  }
}

export async function clearGalleryFreshDetail(key: string): Promise<void> {
  const store = flare.storage.open(NS_GALLERY);
  for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
    try {
      const snap = await store.read([key]);
      const prev = snap.values[key] as unknown as GalleryCacheEntry | undefined;
      if (!prev) return;
      const next: GalleryCacheEntry = { ...prev };
      delete next.freshDetail;
      delete next.freshDetailAt;
      await store.write(
        { set: { [key]: next as unknown as JsonValue } },
        { expectedRevision: snap.revision },
      );
      return;
    } catch (err) {
      if (isConflictError(err) && attempt + 1 < CAS_MAX_ATTEMPTS) continue;
      return;
    }
  }
}

export function nlCacheKey(gid: string, page: number): string {
  return `${gid}:${page}`;
}

export async function readNlToken(gid: string, page: number): Promise<string | null> {
  const key = nlCacheKey(gid, page);
  try {
    const snap = await flare.storage.open(NS_NL).read([key]);
    const entry = snap.values[key] as unknown as NlCacheEntry | undefined;
    if (entry && typeof entry.nl === "string" && entry.nl.length > 0) {
      return entry.nl;
    }
  } catch {
    // Graceful fallback when storage read fails.
  }
  return null;
}

export async function writeNlToken(gid: string, page: number, nl: string | null): Promise<void> {
  const key = nlCacheKey(gid, page);
  const store = flare.storage.open(NS_NL);
  for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
    try {
      const snap = await store.read();
      if (nl === null || nl === "") {
        if (!Object.prototype.hasOwnProperty.call(snap.values, key)) return;
        await store.write({ remove: [key] }, { expectedRevision: snap.revision });
        return;
      }
      const entry: NlCacheEntry = { nl, updatedAt: Date.now() };
      const remove = computeEvictionKeys(snap.values as Record<string, unknown>, key, MAX_NL_CACHE);
      await store.write(
        remove.length
          ? { set: { [key]: entry as unknown as JsonValue }, remove }
          : { set: { [key]: entry as unknown as JsonValue } },
        { expectedRevision: snap.revision },
      );
      return;
    } catch (err) {
      if (isConflictError(err) && attempt + 1 < CAS_MAX_ATTEMPTS) continue;
      if (isQuotaOrStorageError(err)) return;
      return;
    }
  }
}
