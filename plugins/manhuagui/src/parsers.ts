import { decompressFromBase64 } from "./lzstring";
import { buildImageHeaders, orderedCdnBases, PluginOptions } from "./options";
import { ChapterImagePayload, extractChapterImageData } from "./unpacker";

const FALLBACK_TIMESTAMP = "2000-01-01T00:00:00Z";
const DEFAULT_COVER_WIDTH = 210;
const DEFAULT_COVER_HEIGHT = 280;
const DATE_REGEX = /(\d{4})-(\d{1,2})-(\d{1,2})/;

function parsePositiveDim(raw: string): number | null {
  if (!raw) return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  return rounded >= 1 && rounded <= 100_000 ? rounded : null;
}

function parseStyleDim(style: string, prop: "width" | "height"): number | null {
  if (!style) return null;
  const re = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*px`, "i");
  const m = re.exec(style);
  return m ? parsePositiveDim(m[1]) : null;
}

function extractCoverDimensions(raw: {
  style?: string;
  width?: string;
  height?: string;
}): { width: number; height: number } {
  const w = parseStyleDim(raw.style || "", "width") ?? parsePositiveDim(raw.width || "");
  const h = parseStyleDim(raw.style || "", "height") ?? parsePositiveDim(raw.height || "");
  if (w !== null && h !== null) {
    return { width: w, height: h };
  }
  return { width: DEFAULT_COVER_WIDTH, height: DEFAULT_COVER_HEIGHT };
}
const COMIC_ID_REGEX = /\/comic\/(\d+)(?:\/|$)/i;
const CHAPTER_ID_REGEX = /\/comic\/(\d+)\/(\d+)\.html/i;
const GENRE_SLUG_REGEX = /\/list\/([a-z0-9_-]+)\/?$/i;

export interface EncodedPageToken {
  p: string;
  f: string;
  e: string;
  m: string;
}

export function extractComicId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const match = COMIC_ID_REGEX.exec(trimmed);
  return match ? match[1] : null;
}

export function extractChapterId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  const match = CHAPTER_ID_REGEX.exec(trimmed);
  return match ? match[2] : null;
}

export function extractGenreSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[?#].*$/, "");
  const match = GENRE_SLUG_REGEX.exec(cleaned);
  return match ? match[1].toLowerCase() : null;
}

export function parseDateToIso(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const match = DATE_REGEX.exec(raw);
  if (!match) return undefined;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return undefined;
  }
  const mm = month < 10 ? `0${month}` : String(month);
  const dd = day < 10 ? `0${day}` : String(day);
  return `${year}-${mm}-${dd}T00:00:00Z`;
}

function encodePathSegmentSafe(segment: string): string {
  // Preserve existing %XX sequences while percent-encoding spaces, non-ASCII, and unsafe chars.
  return segment.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~!$&'()*+,;=:@]/g, (match) => {
    if (match.length === 3 && match.charAt(0) === "%") return match;
    return encodeURIComponent(match);
  });
}

export function normalizeHttpsUrl(
  raw: string | null | undefined,
  stripFragment = false,
): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim();
  if (!value) return undefined;

  if (value.startsWith("//")) {
    value = `https:${value}`;
  } else if (/^http:\/\//i.test(value)) {
    value = `https://${value.slice(7)}`;
  }

  if (!/^https:\/\//i.test(value)) return undefined;
  if (stripFragment) {
    const hashIdx = value.indexOf("#");
    if (hashIdx >= 0) value = value.slice(0, hashIdx);
  }

  const withoutScheme = value.slice(8);
  const slashIdx = withoutScheme.indexOf("/");
  const queryIdx = withoutScheme.indexOf("?");
  const authorityEnd =
    slashIdx >= 0 && queryIdx >= 0
      ? Math.min(slashIdx, queryIdx)
      : slashIdx >= 0
        ? slashIdx
        : queryIdx >= 0
          ? queryIdx
          : withoutScheme.length;

  const authority = withoutScheme.slice(0, authorityEnd);
  if (!authority || /[\s@\\]/.test(authority)) return undefined;

  const rest = withoutScheme.slice(authorityEnd);
  const qPos = rest.indexOf("?");
  const rawPath = qPos >= 0 ? rest.slice(0, qPos) : rest;
  const rawQuery = qPos >= 0 ? rest.slice(qPos + 1) : "";

  const encodedPath = rawPath
    .split("/")
    .map((segment) => encodePathSegmentSafe(segment))
    .join("/");
  const encodedQuery = rawQuery
    ? `?${rawQuery.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~!$&'()*+,;=:@/?]/g, (m) => (m.length === 3 && m.charAt(0) === "%" ? m : encodeURIComponent(m)))}`
    : "";

  const finalUrl = `https://${authority}${encodedPath}${encodedQuery}`;
  if (finalUrl.length > 8192 || /[\u0000-\u001f\u007f\s]/.test(finalUrl)) {
    return undefined;
  }
  return finalUrl;
}

export function buildChapterImageUrl(cdnBase: string, token: EncodedPageToken): string {
  const joinedPath = token.p.endsWith("/") || token.f.startsWith("/") ? `${token.p}${token.f}` : `${token.p}/${token.f}`;
  const normalizedPath = joinedPath.startsWith("/") ? joinedPath : `/${joinedPath}`;
  const queryParts: string[] = [];
  if (token.e) queryParts.push(`e=${encodeURIComponent(token.e)}`);
  if (token.m) queryParts.push(`m=${encodeURIComponent(token.m)}`);
  const query = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
  const url = normalizeHttpsUrl(`${cdnBase}${normalizedPath}${query}`, true);
  if (!url) {
    throw flare.error({
      code: "InvalidResponse",
      message: {
        key: "error.invalidResponse",
        fallback: "漫画柜返回了无法解析的页面内容",
      },
    });
  }
  return url;
}

function asString(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function asObject(value: JsonValue | undefined): Record<string, JsonValue> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, JsonValue>)
    : null;
}

function asArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

function makeMangaTimelineItem(params: {
  comicId: string;
  host: string;
  origin: string;
  title: string;
  subtitle?: string;
  coverUrl?: string;
  coverWidth?: number;
  coverHeight?: number;
  createdAt?: string;
}): TimelineItemV1 {
  const lines = [params.title];
  if (params.subtitle && params.subtitle !== params.title) {
    lines.push(params.subtitle);
  }
  const media: MediaV1[] | undefined = params.coverUrl
    ? [
        {
          id: `cover-${params.comicId}`,
          type: "image",
          url: params.coverUrl,
          width: params.coverWidth ?? DEFAULT_COVER_WIDTH,
          height: params.coverHeight ?? DEFAULT_COVER_HEIGHT,
          description: params.title,
          customHeaders: buildImageHeaders(params.origin),
        },
      ]
    : undefined;

  return {
    type: "post",
    post: {
      key: { id: params.comicId, host: params.host },
      createdAt: params.createdAt ?? FALLBACK_TIMESTAMP,
      content: { format: "plain", value: lines.join("\n") },
      url: `https://${params.host}/comic/${params.comicId}/`,
      media,
      detailType: "manga",
      showGalleryContent: true,
    },
  };
}

export async function parseCatalogListPage(
  html: string,
  baseUrl: string,
  origin: string,
  host: string,
  currentPage: number,
): Promise<PageV1<TimelineItemV1>> {
  const doc = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      hasNext: { selector: "span.current + a", extract: "exists" },
      items: {
        selector: "ul#contList > li",
        all: true,
        limit: 100,
        fields: {
          href: { selector: "a.bcover", extract: "attr", name: "href", absoluteUrl: true },
          titleAttr: { selector: "a.bcover", extract: "attr", name: "title" },
          titleText: { selector: "p.ell > a", extract: "text" },
          coverSrc: { selector: "a.bcover img", extract: "attr", name: "src", absoluteUrl: true },
          coverDataSrc: { selector: "a.bcover img", extract: "attr", name: "data-src", absoluteUrl: true },
          coverStyle: { selector: "a.bcover img", extract: "attr", name: "style" },
          coverWidth: { selector: "a.bcover img", extract: "attr", name: "width" },
          coverHeight: { selector: "a.bcover img", extract: "attr", name: "height" },
          latest: { selector: "a.bcover span.tt", extract: "text" },
          updateOn: { selector: "span.updateon", extract: "text" },
        },
      },
    },
  });

  const seen = new Set<string>();
  const items: TimelineItemV1[] = [];
  for (const raw of asArray(doc.items)) {
    const row = asObject(raw);
    if (!row) continue;
    const comicId = extractComicId(asString(row.href));
    const title = asString(row.titleAttr) || asString(row.titleText);
    if (!comicId || !title || seen.has(comicId)) continue;
    seen.add(comicId);

    const coverUrl = normalizeHttpsUrl(asString(row.coverSrc) || asString(row.coverDataSrc));
    const coverDims = extractCoverDimensions({
      style: asString(row.coverStyle),
      width: asString(row.coverWidth),
      height: asString(row.coverHeight),
    });
    const latest = asString(row.latest);
    const updateOn = asString(row.updateOn);
    const createdAt = parseDateToIso(updateOn);
    const subtitle = latest || updateOn || undefined;

    items.push(
      makeMangaTimelineItem({
        comicId,
        host,
        origin,
        title,
        subtitle,
        coverUrl,
        coverWidth: coverDims.width,
        coverHeight: coverDims.height,
        createdAt,
      }),
    );
  }

  const hasNext = doc.hasNext === true && items.length > 0;
  return hasNext
    ? { items, olderCursor: String(currentPage + 1), endReached: false }
    : { items, endReached: true };
}

export async function parseSearchResultPage(
  html: string,
  baseUrl: string,
  origin: string,
  host: string,
  currentPage: number,
): Promise<PageV1<TimelineItemV1>> {
  const doc = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      hasNext: { selector: "span.current + a", extract: "exists" },
      items: {
        selector: "div.book-result > ul > li",
        all: true,
        limit: 100,
        fields: {
          href: { selector: "div.book-detail dl > dt > a", extract: "attr", name: "href", absoluteUrl: true },
          titleAttr: { selector: "div.book-detail dl > dt > a", extract: "attr", name: "title" },
          titleText: { selector: "div.book-detail dl > dt > a", extract: "text" },
          coverSrc: { selector: "div.book-cover > a.bcover > img", extract: "attr", name: "src", absoluteUrl: true },
          coverDataSrc: { selector: "div.book-cover > a.bcover > img", extract: "attr", name: "data-src", absoluteUrl: true },
          coverStyle: { selector: "div.book-cover > a.bcover > img", extract: "attr", name: "style" },
          coverWidth: { selector: "div.book-cover > a.bcover > img", extract: "attr", name: "width" },
          coverHeight: { selector: "div.book-cover > a.bcover > img", extract: "attr", name: "height" },
          latest: { selector: "div.book-cover span.tt", extract: "text" },
          statusText: { selector: "div.book-detail dd.status", extract: "text" },
          intro: { selector: "div.book-detail dd.intro", extract: "text" },
        },
      },
    },
  });

  const seen = new Set<string>();
  const items: TimelineItemV1[] = [];
  for (const raw of asArray(doc.items)) {
    const row = asObject(raw);
    if (!row) continue;
    const comicId = extractComicId(asString(row.href));
    const title = asString(row.titleAttr) || asString(row.titleText);
    if (!comicId || !title || seen.has(comicId)) continue;
    seen.add(comicId);

    const coverUrl = normalizeHttpsUrl(asString(row.coverSrc) || asString(row.coverDataSrc));
    const coverDims = extractCoverDimensions({
      style: asString(row.coverStyle),
      width: asString(row.coverWidth),
      height: asString(row.coverHeight),
    });
    const latest = asString(row.latest);
    const statusText = asString(row.statusText);
    const intro = asString(row.intro);
    const createdAt = parseDateToIso(statusText);
    const subtitleParts = [latest || statusText, intro].filter((part) => part.length > 0);

    items.push(
      makeMangaTimelineItem({
        comicId,
        host,
        origin,
        title,
        subtitle: subtitleParts.join("\n") || undefined,
        coverUrl,
        coverWidth: coverDims.width,
        coverHeight: coverDims.height,
        createdAt,
      }),
    );
  }

  const hasNext = doc.hasNext === true && items.length > 0;
  return hasNext
    ? { items, olderCursor: String(currentPage + 1), endReached: false }
    : { items, endReached: true };
}

export async function parseRankPage(
  html: string,
  baseUrl: string,
  origin: string,
  host: string,
): Promise<PageV1<TimelineItemV1>> {
  const doc = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      rows: {
        selector: "td.rank-title",
        all: true,
        limit: 100,
        fields: {
          href: { selector: "a", extract: "attr", name: "href", absoluteUrl: true },
          title: { selector: "a", extract: "text" },
        },
      },
    },
  });

  const seen = new Set<string>();
  const items: TimelineItemV1[] = [];
  let rank = 0;
  for (const raw of asArray(doc.rows)) {
    const row = asObject(raw);
    if (!row) continue;
    const comicId = extractComicId(asString(row.href));
    const title = asString(row.title);
    if (!comicId || !title || seen.has(comicId)) continue;
    seen.add(comicId);
    rank += 1;

    items.push(
      makeMangaTimelineItem({
        comicId,
        host,
        origin,
        title: `${rank}. ${title}`,
      }),
    );
  }

  return { items, endReached: true };
}

function parseMangaStatus(raw: string): MangaStatusV1 | undefined {
  if (raw.includes("连载中") || raw.includes("連載中")) return "ongoing";
  if (raw.includes("已完结") || raw.includes("已完結")) return "completed";
  return undefined;
}

interface RawChapterLink {
  href: string;
  titleAttr: string;
  label: string;
}

function readRawChapterLinks(rawList: JsonValue): RawChapterLink[] {
  const result: RawChapterLink[] = [];
  for (const entry of asArray(rawList)) {
    const obj = asObject(entry);
    if (!obj) continue;
    result.push({
      href: asString(obj.href),
      titleAttr: asString(obj.titleAttr),
      label: asString(obj.label),
    });
  }
  return result;
}

async function extractChapterGroupsFromHtml(
  html: string,
  baseUrl: string,
  latestChapterHref: string,
  latestChapterDate: string | undefined,
  isChapterFragment = false,
): Promise<MangaChapterGroupV1[]> {
  let headings: string[] = [];
  let sections: JsonValue[] = [];
  const latestChapterId = extractChapterId(latestChapterHref);

  try {
    const extracted = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        scopedHeadings: { selector: "div.chapter h4, [id^=chapter-list-] h4", all: true, limit: 32, extract: "text" },
        fragmentHeadings: isChapterFragment
          ? { selector: "h4", all: true, limit: 32, extract: "text" }
          : { selector: "div.chapter h4", all: true, limit: 32, extract: "text" },
        sections: {
          selector: "[id^=chapter-list-]",
          all: true,
          limit: 32,
          fields: {
            lists: {
              selector: "ul",
              all: true,
              limit: 64,
              fields: {
                status0Links: {
                  selector: "li > a.status0",
                  all: true,
                  limit: 2000,
                  fields: {
                    href: { extract: "attr", name: "href", absoluteUrl: true },
                    titleAttr: { extract: "attr", name: "title" },
                    label: { extract: "text" },
                  },
                },
              },
            },
          },
        },
      },
    });
    const scoped = asArray(extracted.scopedHeadings).map((item) => asString(item)).filter((item) => item.length > 0);
    const fragment = asArray(extracted.fragmentHeadings).map((item) => asString(item)).filter((item) => item.length > 0);
    headings = scoped.length > 0 ? scoped : fragment;
    sections = asArray(extracted.sections);
  } catch {
    // Fallback for extremely large chapter lists that approach the nested visited-node budget.
    const flat = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        links: {
          selector: "[id^=chapter-list-] li > a.status0",
          all: true,
          limit: 2000,
          fields: {
            href: { extract: "attr", name: "href", absoluteUrl: true },
            titleAttr: { extract: "attr", name: "title" },
            label: { extract: "text" },
          },
        },
      },
    });
    const fallbackLinks = readRawChapterLinks(flat.links).reverse();
    const seenIds = new Set<string>();
    const chapters: MangaChapterV1[] = [];
    for (const link of fallbackLinks) {
      const chapterId = extractChapterId(link.href);
      const chapterUrl = normalizeHttpsUrl(link.href, true);
      const title = link.titleAttr || link.label;
      if (!chapterId || !title || seenIds.has(chapterId)) continue;
      seenIds.add(chapterId);
      chapters.push({
        id: chapterId,
        title,
        url: chapterUrl,
        uploadedAt: latestChapterId && chapterId === latestChapterId ? latestChapterDate : undefined,
      });
    }
    return chapters.length > 0
      ? [{ id: "group-1", title: { key: "chapterGroup.default", fallback: "章节列表" }, chapters }]
      : [];
  }

  // Fallback selector when a page/fixture omits `.status0` on chapter anchors.
  const hasAnyStatus0 = sections.some((sec) => {
    const secObj = asObject(sec);
    if (!secObj) return false;
    return asArray(secObj.lists).some((ul) => {
      const ulObj = asObject(ul);
      return ulObj ? asArray(ulObj.status0Links).length > 0 : false;
    });
  });

  if (!hasAnyStatus0 && sections.length > 0) {
    const alt = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        sections: {
          selector: "[id^=chapter-list-]",
          all: true,
          limit: 32,
          fields: {
            lists: {
              selector: "ul",
              all: true,
              limit: 64,
              fields: {
                status0Links: {
                  selector: "li > a",
                  all: true,
                  limit: 2000,
                  fields: {
                    href: { extract: "attr", name: "href", absoluteUrl: true },
                    titleAttr: { extract: "attr", name: "title" },
                    label: { extract: "text" },
                  },
                },
              },
            },
          },
        },
      },
    });
    sections = asArray(alt.sections);
  }

  const seenChapterIds = new Set<string>();
  const groups: MangaChapterGroupV1[] = [];
  let totalChapters = 0;

  for (let i = 0; i < sections.length && groups.length < 32 && totalChapters < 5000; i += 1) {
    const sectionObj = asObject(sections[i]);
    if (!sectionObj) continue;

    // Manhuagui stores older ul blocks first, with chapters descending inside each ul.
    // Iterating ul forward and reversing each ul yields ascending reading order (ch 1 -> latest).
    const chapters: MangaChapterV1[] = [];
    for (const rawUl of asArray(sectionObj.lists)) {
      const ulObj = asObject(rawUl);
      if (!ulObj) continue;
      const ulChapters = readRawChapterLinks(ulObj.status0Links).reverse();
      for (const link of ulChapters) {
        if (totalChapters >= 5000) break;
        const chapterId = extractChapterId(link.href);
        const chapterUrl = normalizeHttpsUrl(link.href, true);
        const title = link.titleAttr || link.label;
        if (!chapterId || !title || seenChapterIds.has(chapterId)) continue;
        seenChapterIds.add(chapterId);
        totalChapters += 1;

        const isLatest = latestChapterId !== null && chapterId === latestChapterId;
        chapters.push({
          id: chapterId,
          title,
          url: chapterUrl,
          uploadedAt: isLatest ? latestChapterDate : undefined,
        });
      }
    }

    if (chapters.length === 0) continue;
    const heading = headings[i];
    groups.push({
      id: `group-${i + 1}`,
      title: heading
        ? { value: heading }
        : {
            key: "chapterGroup.numbered",
            fallback: "章节分组 {index}",
            args: { index: i + 1 },
          },
      chapters,
    });
  }

  return groups;
}

export async function parseMangaDetailPage(
  html: string,
  baseUrl: string,
  origin: string,
  host: string,
  comicId: string,
  options: PluginOptions,
): Promise<MangaV1> {
  const doc = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      title: { selector: "div.book-title > h1", extract: "text" },
      coverSrc: { selector: "p.hcover > img", extract: "attr", name: "src", absoluteUrl: true },
      coverDataSrc: { selector: "p.hcover > img", extract: "attr", name: "data-src", absoluteUrl: true },
      coverStyle: { selector: "p.hcover > img", extract: "attr", name: "style" },
      coverWidth: { selector: "p.hcover > img", extract: "attr", name: "width" },
      coverHeight: { selector: "p.hcover > img", extract: "attr", name: "height" },
      introAll: { selector: "div#intro-all", extract: "text" },
      introCut: { selector: "div#intro-cut", extract: "text" },
      authors: {
        selector: "span:contains(漫画作者) > a, span:contains(漫畫作者) > a",
        all: true,
        limit: 64,
        fields: {
          name: { extract: "text" },
        },
      },
      genres: {
        selector: "span:contains(漫画剧情) > a, span:contains(漫畫劇情) > a",
        all: true,
        limit: 64,
        fields: {
          name: { extract: "text" },
          href: { extract: "attr", name: "href" },
        },
      },
      status: { selector: "div.book-detail > ul.detail-list > li.status > span > span", extract: "text" },
      latestHref: { selector: "div.book-detail > ul.detail-list > li.status > span > a.blue", extract: "attr", name: "href" },
      statusRedTexts: {
        selector: "div.book-detail > ul.detail-list > li.status > span > span.red",
        all: true,
        limit: 8,
        extract: "text",
      },
      viewState: { selector: "#__VIEWSTATE", extract: "attr", name: "value" },
      hasErrorAudit: { selector: "#erroraudit_show", extract: "exists" },
    },
  });

  const title = asString(doc.title);
  if (!title) {
    throw flare.error({
      code: "NotFound",
      message: {
        key: "error.notFound",
        fallback: "未找到对应的漫画或章节",
      },
    });
  }

  const coverUrl = normalizeHttpsUrl(asString(doc.coverSrc) || asString(doc.coverDataSrc));
  const coverDims = extractCoverDimensions({
    style: asString(doc.coverStyle),
    width: asString(doc.coverWidth),
    height: asString(doc.coverHeight),
  });
  const cover: (MediaV1 & { type: "image" }) | undefined = coverUrl
    ? {
        id: `cover-${comicId}`,
        type: "image",
        url: coverUrl,
        width: coverDims.width,
        height: coverDims.height,
        description: title,
        customHeaders: buildImageHeaders(origin),
      }
    : undefined;

  const authors = Array.from(
    new Set(
      asArray(doc.authors)
        .map((item) => asString(asObject(item)?.name))
        .filter((name) => name.length > 0 && !/[\u0000-\u001f\u007f]/.test(name)),
    ),
  ).slice(0, 64);

  const genreTags: MangaTagV1[] = [];
  const seenGenres = new Set<string>();
  for (const rawGenre of asArray(doc.genres)) {
    const obj = asObject(rawGenre);
    if (!obj) continue;
    const name = asString(obj.name);
    if (!name || seenGenres.has(name) || /[\u0000-\u001f\u007f]/.test(name)) continue;
    seenGenres.add(name);
    const slug = extractGenreSlug(asString(obj.href));
    genreTags.push(
      slug
        ? {
            name,
            target: {
              type: "timelinePage",
              pageId: "list",
              title: { value: name },
              parameters: { slug },
              display: "Grid",
            },
          }
        : { name },
    );
  }

  const authorTags: MangaTagV1[] = authors.map((name) => ({
    name,
    target: {
      type: "timelinePage",
      pageId: "search",
      title: { value: name },
      parameters: { query: name },
      display: "Grid",
    },
  }));

  const tagGroups: MangaTagGroupV1[] = [];
  if (genreTags.length > 0) {
    tagGroups.push({
      id: "genres",
      title: { key: "tagGroup.genres", fallback: "剧情分类" },
      tags: genreTags,
    });
  }
  if (authorTags.length > 0) {
    tagGroups.push({
      id: "authors",
      title: { key: "tagGroup.authors", fallback: "漫画作者" },
      tags: authorTags,
    });
  }

  const statusRedList = asArray(doc.statusRedTexts).map((item) => asString(item));
  const latestDate = parseDateToIso(statusRedList[statusRedList.length - 1]);
  const latestHref = asString(doc.latestHref);
  const viewState = asString(doc.viewState);
  const hasErrorAudit = doc.hasErrorAudit === true;

  let intro = asString(doc.introAll) || asString(doc.introCut);
  let chapterGroups: MangaChapterGroupV1[] = [];

  if (viewState) {
    if (!options.showR18) {
      const notice = "⚠️ 此作品需要开启 R18 开关：请前往「设置 → 插件 → 漫画柜 → 设置」开启「显示 R18 作品」后刷新。";
      intro = intro ? `${notice}\n\n${intro}` : notice;
    } else {
      let decodedChapterHtml: string;
      try {
        decodedChapterHtml = decompressFromBase64(viewState.replace(/\s+/g, ""));
      } catch {
        throw flare.error({
          code: "InvalidResponse",
          message: {
            key: "error.invalidResponse",
            fallback: "漫画柜返回了无法解析的页面内容",
          },
        });
      }
      chapterGroups = await extractChapterGroupsFromHtml(decodedChapterHtml, baseUrl, latestHref, latestDate, true);
      if (chapterGroups.length === 0) {
        chapterGroups = await extractChapterGroupsFromHtml(html, baseUrl, latestHref, latestDate);
      }
    }
  } else if (hasErrorAudit && !options.showR18) {
    const notice = "⚠️ 此作品需要开启 R18 开关：请前往「设置 → 插件 → 漫画柜 → 设置」开启「显示 R18 作品」后刷新。";
    intro = intro ? `${notice}\n\n${intro}` : notice;
  } else {
    chapterGroups = await extractChapterGroupsFromHtml(html, baseUrl, latestHref, latestDate);
  }

  const manga: MangaV1 = {
    key: { id: comicId, host },
    title,
    cover,
    authors: authors.length > 0 ? authors : undefined,
    status: parseMangaStatus(asString(doc.status)),
    content: intro ? { format: "plain", value: intro } : undefined,
    url: `https://${host}/comic/${comicId}/`,
    updatedAt: latestDate,
    readingDirection: options.readingDirection,
    tagGroups: tagGroups.length > 0 ? tagGroups : undefined,
    chapterGroups: chapterGroups.length > 0 ? chapterGroups : undefined,
    sourceLanguages: ["zh"],
  };

  return manga;
}

export async function parseChapterPayloadFromHtml(
  html: string,
  baseUrl: string,
  options: PluginOptions,
): Promise<ChapterImagePayload> {
  const check = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      hasErrorAudit: { selector: "#erroraudit_show", extract: "exists" },
    },
  });

  if (check.hasErrorAudit === true && !options.showR18) {
    throw flare.error({
      code: "Unsupported",
      message: {
        key: "error.r18Required",
        fallback: "此作品需要开启 R18 显示开关，请前往插件设置开启后重试",
      },
    });
  }

  // Note: On Manhuagui, `#erroraudit_show` stays present in server-rendered R18 chapter HTML
  // even when `Cookie: isAdult=1` is sent (the website removes it client-side via JS).
  // Always attempt to extract `SMH.imgData` when `showR18` is enabled; only report R18 blocked
  // if the image payload itself is genuinely missing/unparseable.
  try {
    return extractChapterImageData(html);
  } catch {
    if (check.hasErrorAudit === true) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.r18Blocked",
          fallback: "R18 作品无法访问，当前 IP 可能被漫画柜屏蔽或开关尚未生效",
        },
      });
    }
    throw flare.error({
      code: "InvalidResponse",
      message: {
        key: "error.invalidResponse",
        fallback: "漫画柜返回了无法解析的页面内容",
      },
    });
  }
}

export function encodePageToken(payload: ChapterImagePayload, file: string): string {
  const token: EncodedPageToken = {
    p: payload.path,
    f: file,
    e: payload.e,
    m: payload.m,
  };
  return JSON.stringify(token);
}

export function decodePageToken(raw: string): EncodedPageToken {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw flare.error({
      code: "Validation",
      message: {
        key: "error.invalidManga",
        fallback: "无效的漫画或章节标识",
      },
    });
  }
  const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  if (!obj || typeof obj.p !== "string" || typeof obj.f !== "string") {
    throw flare.error({
      code: "Validation",
      message: {
        key: "error.invalidManga",
        fallback: "无效的漫画或章节标识",
      },
    });
  }
  return {
    p: obj.p,
    f: obj.f,
    e: typeof obj.e === "string" ? obj.e : "",
    m: typeof obj.m === "string" ? obj.m : "",
  };
}

export function buildMangaPagesResponse(
  payload: ChapterImagePayload,
  cursorRequested = false,
): MangaPagesV1 {
  const pages: MangaPageV1[] = payload.files.slice(0, 2000).map((file, index) => ({
    id: String(index + 1),
    pageToken: encodePageToken(payload, file),
  }));

  if (pages.length === 0) {
    throw flare.error({
      code: "NotFound",
      message: {
        key: "error.notFound",
        fallback: "未找到对应的漫画或章节",
      },
    });
  }

  return cursorRequested
    ? { pages, endReached: true }
    : { pages, offset: 0, totalCount: pages.length, endReached: true };
}

export function pickCdnForAttempt(
  options: PluginOptions,
  reason: MangaPageImageReasonV1 | undefined,
  attempt: number,
  failedUrl: string | undefined,
): string {
  const [primary, secondary] = orderedCdnBases(options.imageCdn);
  if (reason === "imageLoadFailed") {
    if (failedUrl && failedUrl.toLowerCase().startsWith(primary)) {
      return secondary;
    }
    if (failedUrl && failedUrl.toLowerCase().startsWith(secondary)) {
      return primary;
    }
    return attempt % 2 === 1 ? secondary : primary;
  }
  return primary;
}

export function buildPageMedia(
  pageId: string,
  origin: string,
  cdnBase: string,
  token: EncodedPageToken,
): MangaPageMediaV1 {
  const url = buildChapterImageUrl(cdnBase, token);
  const type: "image" | "gif" = /\.gif(?:$|\?)/i.test(token.f) ? "gif" : "image";
  return {
    id: pageId,
    type,
    url,
    customHeaders: buildImageHeaders(origin),
  };
}
