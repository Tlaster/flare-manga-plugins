export type ImageCdnPreference = "auto" | "i" | "cf";

export interface PluginOptions {
  showR18: boolean;
  imageCdn: ImageCdnPreference;
  readingDirection: MangaReadingDirectionV1;
}

export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

export const ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7";

export const PRIMARY_CDN = "https://i.hamreus.com";
export const SECONDARY_CDN = "https://cf.hamreus.com";

export const DEFAULT_OPTIONS: PluginOptions = {
  showR18: false,
  imageCdn: "auto",
  readingDirection: "rtl",
};

export function normalizeImageCdn(value: unknown): ImageCdnPreference {
  return value === "i" || value === "cf" || value === "auto" ? value : "auto";
}

export function normalizeReadingDirection(value: unknown): MangaReadingDirectionV1 {
  return value === "rtl" || value === "ltr" || value === "webtoon" ? value : "rtl";
}

export function orderedCdnBases(preference: ImageCdnPreference): [string, string] {
  return preference === "cf" ? [SECONDARY_CDN, PRIMARY_CDN] : [PRIMARY_CDN, SECONDARY_CDN];
}

export function buildImageHeaders(origin: string): Record<string, string> {
  return {
    Referer: `${origin}/`,
    "User-Agent": USER_AGENT,
    "Accept-Language": ACCEPT_LANGUAGE,
  };
}

export async function loadPluginOptions(): Promise<PluginOptions> {
  try {
    const store = flare.storage.open("options");
    const snapshot = await store.read(["showR18", "imageCdn", "readingDirection"]);
    return {
      showR18: snapshot.values.showR18 === true,
      imageCdn: normalizeImageCdn(snapshot.values.imageCdn),
      readingDirection: normalizeReadingDirection(snapshot.values.readingDirection),
    };
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}
