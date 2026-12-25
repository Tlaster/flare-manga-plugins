export const EH_ORIGIN = "https://e-hentai.org";
export const EX_ORIGIN = "https://exhentai.org";
export const FORUMS_ORIGIN = "https://forums.e-hentai.org";
export const API_ORIGIN = "https://api.e-hentai.org";

export const NS_OPTIONS = "options";
export const NS_GALLERY = "cache_gallery";
export const NS_NL = "cache_nl";
export const NS_FAVNAMES = "cache_favnames";

export interface EhCategory {
  readonly id: string;
  readonly name: string;
  readonly bit: number;
  readonly labelKey: string;
}

export const EH_CATEGORIES: readonly EhCategory[] = [
  { id: "doujinshi", name: "Doujinshi", bit: 2, labelKey: "cat.doujinshi" },
  { id: "manga", name: "Manga", bit: 4, labelKey: "cat.manga" },
  { id: "artistcg", name: "Artist CG", bit: 8, labelKey: "cat.artistcg" },
  { id: "gamecg", name: "Game CG", bit: 16, labelKey: "cat.gamecg" },
  { id: "western", name: "Western", bit: 512, labelKey: "cat.western" },
  { id: "nonh", name: "Non-H", bit: 256, labelKey: "cat.nonh" },
  { id: "imageset", name: "Image Set", bit: 32, labelKey: "cat.imageset" },
  { id: "cosplay", name: "Cosplay", bit: 64, labelKey: "cat.cosplay" },
  { id: "asianporn", name: "Asian Porn", bit: 128, labelKey: "cat.asianporn" },
  { id: "misc", name: "Misc", bit: 1, labelKey: "cat.misc" },
];

export const ALL_CATS_MASK = 1023;

export const FAV_BORDER_HEX_COLORS: readonly string[] = [
  "000",
  "f00",
  "fa0",
  "dd0",
  "080",
  "9f4",
  "4bf",
  "00f",
  "508",
  "e8e",
];

export const NEGOTIATED_ACCOUNT_CAPABILITIES: Record<string, string[]> = {
  "flare.datasource.timeline/v1": ["page"],
  "flare.datasource.tab-catalog/v1": ["page"],
  "flare.datasource.timeline-page/v1": ["load"],
  "flare.datasource.search/v1": ["searchPage"],
  "flare.datasource.profile/v1": ["byId", "byHandle", "timeline"],
  "flare.datasource.manga/v1": ["detail", "pages", "pageImage", "comments"],
  "flare.datasource.post/v1": ["mutate"],
  "flare.datasource.session-challenge/v1": ["complete"],
  "flare.datasource.account-capabilities/v1": ["negotiate"],
};

export type ToplistPeriod = "11" | "12" | "13" | "15";
export type ReadingDirectionSetting = "rtl" | "ltr" | "webtoon";

export interface EhOptions {
  excludedCats: number;
  defaultFavSlot: number;
  preferJapaneseTitle: boolean;
  bypassContentWarning: boolean;
  defaultToplistPeriod: ToplistPeriod;
  readingDirection: ReadingDirectionSetting;
  loadOriginal: boolean;
  useMpv: boolean;
}

export interface EhCredential {
  memberId: string;
  passHash: string;
  igneous?: string;
  sk?: string;
  hathPerks?: string;
  cfClearance?: string;
  userAgent?: string;
  username?: string;
  avatarUrl?: string;
}

export interface ParsedGalleryCard {
  gid: string;
  token: string;
  url: string;
  title: string;
  coverUrl: string | null;
  coverWidth?: number;
  coverHeight?: number;
  category: string;
  uploader: string | null;
  postedAt: string;
  rating: number | null;
  pages: number | null;
  language: string | null;
  favoriteSlot: number | null;
  tags: string[];
}

export interface ParsedThumbEntry {
  pageNum: number;
  ptoken: string;
  previewUrl: string | null;
}

export interface ParsedCommentEntry {
  id: string;
  author: string;
  postedAt: string;
  score: string | null;
  isUploader: boolean;
  bodyHtml: string;
}

export interface ParsedGalleryVersion {
  gid: string;
  token: string;
  title: string;
  postedAt: string;
}

export interface ParsedTagGroup {
  namespace: string;
  tags: string[];
}

export interface ParsedGalleryDetail {
  gid: string;
  token: string;
  url: string;
  titleEn: string;
  titleJp: string | null;
  coverUrl: string | null;
  coverWidth?: number;
  coverHeight?: number;
  category: string;
  uploader: string | null;
  postedAt: string;
  parentUrl: string | null;
  visible: string | null;
  language: string | null;
  fileSize: string | null;
  totalCount: number;
  favoritesCount: number | null;
  rating: number | null;
  ratingCount: number | null;
  isFavorited: boolean;
  favoriteSlotName: string | null;
  tagGroups: ParsedTagGroup[];
  newerVersions: ParsedGalleryVersion[];
  page0Thumbs: ParsedThumbEntry[];
  comments: ParsedCommentEntry[];
  hasMoreComments: boolean;
}

export interface MpvImageItem {
  n: string;
  k: string;
  t?: string;
}

export interface MpvDispatchResult {
  imageUrl: string;
  fullImgPath: string | null;
  nlToken: string | null;
  width?: number;
  height?: number;
  is509: boolean;
  error: string | null;
}

export interface GalleryCacheEntry {
  totalCount: number;
  pageSize: number;
  thumbsByPage: Record<string, ParsedThumbEntry[]>;
  mpvUnavailable?: boolean;
  mpvKey?: string;
  mpvItems?: MpvImageItem[];
  comments?: ParsedCommentEntry[];
  hasMoreComments?: boolean;
  freshDetail?: ParsedGalleryDetail;
  freshDetailAt?: number;
  updatedAt: number;
}

export interface NlCacheEntry {
  nl: string;
  updatedAt: number;
}

export interface FavNamesCacheEntry {
  names: string[];
  updatedAt: number;
}

export interface PageTokenPayload {
  m: "std" | "mpv";
  gid: string;
  token: string;
  p: number;
  pt?: string;
  k?: string;
  mk?: string;
}
