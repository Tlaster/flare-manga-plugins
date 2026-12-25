import {
  ALL_CATS_MASK,
  EhOptions,
  FavNamesCacheEntry,
  NS_FAVNAMES,
  NS_OPTIONS,
  ReadingDirectionSetting,
  ToplistPeriod,
} from "./types";

export const DEFAULT_OPTIONS: Readonly<EhOptions> = {
  excludedCats: 0,
  defaultFavSlot: 0,
  preferJapaneseTitle: true,
  bypassContentWarning: true,
  defaultToplistPeriod: "15",
  readingDirection: "rtl",
  loadOriginal: false,
  useMpv: false,
};

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.trunc(n);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function asBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw;
  return fallback;
}

function asToplistPeriod(raw: unknown): ToplistPeriod {
  if (raw === "11" || raw === "12" || raw === "13" || raw === "15") return raw;
  return DEFAULT_OPTIONS.defaultToplistPeriod;
}

function asReadingDirection(raw: unknown): ReadingDirectionSetting {
  if (raw === "rtl" || raw === "ltr" || raw === "webtoon") return raw;
  return DEFAULT_OPTIONS.readingDirection;
}

export function normalizeOptions(raw: Record<string, unknown> | undefined): EhOptions {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    excludedCats: clampInt(src.excludedCats, 0, ALL_CATS_MASK, DEFAULT_OPTIONS.excludedCats),
    defaultFavSlot: clampInt(src.defaultFavSlot, 0, 9, DEFAULT_OPTIONS.defaultFavSlot),
    preferJapaneseTitle: asBool(src.preferJapaneseTitle, DEFAULT_OPTIONS.preferJapaneseTitle),
    bypassContentWarning: asBool(src.bypassContentWarning, DEFAULT_OPTIONS.bypassContentWarning),
    defaultToplistPeriod: asToplistPeriod(src.defaultToplistPeriod),
    readingDirection: asReadingDirection(src.readingDirection),
    loadOriginal: asBool(src.loadOriginal, DEFAULT_OPTIONS.loadOriginal),
    useMpv: asBool(src.useMpv, DEFAULT_OPTIONS.useMpv),
  };
}

export async function readOptions(): Promise<EhOptions> {
  try {
    const snap = await flare.storage.open(NS_OPTIONS).read();
    return normalizeOptions(snap.values as Record<string, unknown>);
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}

export async function readCachedFavNames(accountKey: string): Promise<string[] | null> {
  try {
    const snap = await flare.storage.open(NS_FAVNAMES).read([accountKey]);
    const entry = snap.values[accountKey] as unknown as FavNamesCacheEntry | undefined;
    if (entry && Array.isArray(entry.names) && entry.names.length === 10) {
      return entry.names.map((v, i) => (typeof v === "string" && v.trim() ? v.trim() : `Favorites ${i}`));
    }
  } catch {
    // Cache read failure falls back cleanly.
  }
  return null;
}

export async function writeCachedFavNames(accountKey: string, names: string[]): Promise<void> {
  if (names.length !== 10) return;
  const normalized = names.map((v, i) => (typeof v === "string" && v.trim() ? v.trim() : `Favorites ${i}`));
  try {
    const store = flare.storage.open(NS_FAVNAMES);
    const snap = await store.read();
    const entry: FavNamesCacheEntry = { names: normalized, updatedAt: Date.now() };
    await store.write(
      { set: { [accountKey]: entry as unknown as JsonValue } },
      { expectedRevision: snap.revision },
    );
  } catch {
    // Non-critical cache write: never break foreground flows.
  }
}
