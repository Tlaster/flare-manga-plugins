import { buildMediaCustomHeaders, extractHostFromOrigin } from "../http";
import {
  EhCredential,
  EhOptions,
  FAV_BORDER_HEX_COLORS,
  ParsedGalleryCard,
} from "../types";

export const DEFAULT_EH_COVER_WIDTH = 250;
export const DEFAULT_EH_COVER_HEIGHT = 354;

function parsePositiveDim(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  return rounded >= 1 && rounded <= 100_000 ? rounded : null;
}

function parseStyleDim(style: string | null | undefined, prop: "width" | "height"): number | null {
  if (!style) return null;
  const re = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*px`, "i");
  const m = re.exec(style);
  return m ? parsePositiveDim(m[1]) : null;
}

export function extractDimensions(
  candidates: readonly { style?: string | null; width?: string | null; height?: string | null }[],
): { width: number; height: number } | null {
  for (const c of candidates) {
    const w = parseStyleDim(c.style, "width") ?? parsePositiveDim(c.width);
    const h = parseStyleDim(c.style, "height") ?? parsePositiveDim(c.height);
    if (w !== null && h !== null) {
      return { width: w, height: h };
    }
  }
  return null;
}

export function parseGalleryUrlIds(url: string | null | undefined): { gid: string; token: string } | null {
  if (!url) return null;
  const m = /\/g\/(\d+)\/([0-9a-f]+)/i.exec(url);
  if (!m) return null;
  return { gid: m[1], token: m[2].toLowerCase() };
}

export function normalizeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /^data:/i.test(trimmed) || /^javascript:/i.test(trimmed)) return null;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^http:\/\//i.test(trimmed)) return `https://${trimmed.slice("http://".length)}`;
  return null;
}

export function parseRatingFromStyle(style: string | null | undefined): number | null {
  if (!style) return null;
  const m = /background-position\s*:\s*(-?\d+)px\s+(-?\d+)px/i.exec(style);
  if (!m) return null;
  const x = Math.abs(Number(m[1]));
  const y = Math.abs(Number(m[2]));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let rate = 5 - Math.floor(x / 16);
  if (y >= 21) rate -= 0.5;
  if (rate < 0) rate = 0;
  if (rate > 5) rate = 5;
  return rate;
}

export function parseFavoriteSlotFromStyle(style: string | null | undefined): number | null {
  if (!style) return null;
  const m = /border-color\s*:\s*#([0-9a-f]{3,6})/i.exec(style);
  if (!m) return null;
  let hex = m[1].toLowerCase();
  if (hex.length === 6) {
    hex = `${hex[0]}${hex[2]}${hex[4]}`;
  }
  const idx = FAV_BORDER_HEX_COLORS.indexOf(hex);
  return idx >= 0 ? idx : null;
}

export function parseEhDateToIso(raw: string | null | undefined): string {
  if (raw) {
    const m = /(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(raw);
    if (m) {
      return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`;
    }
  }
  return "1970-01-01T00:00:00Z";
}

function parsePagesNumber(texts: readonly (string | null | undefined)[]): number | null {
  for (const t of texts) {
    if (!t) continue;
    const m = /(\d+)\s*pages?/i.exec(t);
    if (m) return Number(m[1]);
  }
  return null;
}

function extractQueryParam(href: string | null | undefined, param: string): string | null {
  if (!href) return null;
  const qIdx = href.indexOf("?");
  if (qIdx < 0) return null;
  const query = href.slice(qIdx + 1).split("#")[0];
  for (const part of query.split("&")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq);
    if (k === param) {
      const val = part.slice(eq + 1);
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

function extractLanguageFromTags(tags: readonly string[]): string | null {
  for (const tag of tags) {
    const m = /^language:(.+)$/i.exec(tag.trim());
    if (m && m[1].toLowerCase() !== "translated" && m[1].toLowerCase() !== "rewrite") {
      return m[1].trim();
    }
  }
  return null;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim());
}

export async function parseGalleryListHtml(
  html: string,
  baseUrl: string,
  opts?: { isToplist?: boolean; currentToplistPage?: number },
): Promise<{
  items: ParsedGalleryCard[];
  nextCursor: string | null;
  endReached: boolean;
  warning: string | null;
}> {
  const meta = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      hasNav: { selector: "#nb", extract: "exists" },
      hasGld: { selector: ".itg.gld", extract: "exists" },
      hasGlte: { selector: ".itg.glte", extract: "exists" },
      hasGltc: { selector: ".itg.gltc", extract: "exists" },
      hasGltm: { selector: ".itg.gltm", extract: "exists" },
      hasAnyItg: { selector: ".itg", extract: "exists" },
      warning: { selector: ".searchwarn", extract: "text" },
      unextHref: { selector: "#unext", extract: "attr", name: "href", absoluteUrl: true },
      dnextHref: { selector: "#dnext", extract: "attr", name: "href", absoluteUrl: true },
      relNextHref: { selector: ".searchnav a[rel='next']", extract: "attr", name: "href", absoluteUrl: true },
      pttCells: {
        selector: "table.ptt td",
        all: true,
        fields: {
          cls: { extract: "attr", name: "class" },
          text: { extract: "text" },
          href: { selector: "a", extract: "attr", name: "href", absoluteUrl: true },
        },
      },
    },
  });

  const hasNav = Boolean(meta.hasNav);
  const hasAnyItg = Boolean(meta.hasAnyItg);
  const warning = asString(meta.warning) || null;
  if (!hasNav && !hasAnyItg) {
    throw flare.error({
      code: "InvalidResponse",
      message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
    });
  }

  let items: ParsedGalleryCard[] = [];
  if (meta.hasGld) {
    items = await parseThumbnailLayout(html, baseUrl);
  } else if (meta.hasGlte) {
    items = await parseExtendedLayout(html, baseUrl);
  } else if (meta.hasGltc) {
    items = await parseCompactLayout(html, baseUrl);
  } else if (meta.hasGltm) {
    items = await parseMinimalLayout(html, baseUrl);
  } else if (hasAnyItg) {
    // Fallback heuristic if table.itg lacks a layout modifier class
    items = await parseCompactLayout(html, baseUrl);
  }

  let nextCursor: string | null = null;
  if (opts?.isToplist) {
    const pttCells = Array.isArray(meta.pttCells)
      ? (meta.pttCells as { cls?: string | null; text?: string | null; href?: string | null }[])
      : [];
    const lastCell = pttCells.length ? pttCells[pttCells.length - 1] : null;
    const isDisabled = Boolean(lastCell && typeof lastCell.cls === "string" && lastCell.cls.includes("ptdd"));
    const hasNextArrow = Boolean(
      !isDisabled &&
        pttCells.some((c) => asString(c.text) === ">" && Boolean(c.href)),
    );
    const currentPage = opts.currentToplistPage ?? 0;
    if (hasNextArrow && currentPage < 199) {
      nextCursor = String(currentPage + 1);
    }
  } else {
    const candidateHrefs = [
      asString(meta.unextHref),
      asString(meta.dnextHref),
      asString(meta.relNextHref),
    ].filter(Boolean);
    for (const href of candidateHrefs) {
      const nextVal = extractQueryParam(href, "next");
      if (nextVal) {
        nextCursor = nextVal;
        break;
      }
    }
  }

  return {
    items,
    nextCursor,
    endReached: nextCursor === null,
    warning,
  };
}

async function parseThumbnailLayout(html: string, baseUrl: string): Promise<ParsedGalleryCard[]> {
  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: ".itg.gld .gl1t",
    fields: {
      linkUrl: { selector: ".gl4t a, .gl3t a, a[href*='/g/']", extract: "attr", name: "href", absoluteUrl: true },
      titleText: { selector: ".gl4t a, .glname", extract: "text" },
      imgTitle: { selector: ".gl3t img, img", extract: "attr", name: "title" },
      imgDataSrc: { selector: ".gl3t img, img", extract: "attr", name: "data-src", absoluteUrl: true },
      imgSrc: { selector: ".gl3t img, img", extract: "attr", name: "src", absoluteUrl: true },
      imgStyle: { selector: ".gl3t img, img", extract: "attr", name: "style" },
      imgWidth: { selector: ".gl3t img, img", extract: "attr", name: "width" },
      imgHeight: { selector: ".gl3t img, img", extract: "attr", name: "height" },
      boxStyle: { selector: ".gl3t", extract: "attr", name: "style" },
      category: { selector: ".gl5t .cs, .cs, .cn", extract: "text" },
      uploader: { selector: ".gl5t a[href*='/uploader/']", extract: "text" },
      postedText: { selector: "[id^='posted_']", extract: "text" },
      postedStyle: { selector: "[id^='posted_']", extract: "attr", name: "style" },
      ratingStyle: { selector: ".ir", extract: "attr", name: "style" },
      gl5Divs: { selector: ".gl5t div", all: true, extract: "text" },
      tagTitles: { selector: ".gt, .gtl, .gtw", all: true, extract: "attr", name: "title" },
    },
  });

  const out: ParsedGalleryCard[] = [];
  for (const row of rows) {
    const url = asString(row.linkUrl);
    const ids = parseGalleryUrlIds(url);
    if (!ids) continue;
    const tags = asStringArray(row.tagTitles);
    const gl5Divs = asStringArray(row.gl5Divs);
    const title = asString(row.titleText) || asString(row.imgTitle) || `Gallery ${ids.gid}`;
    const coverUrl = normalizeHttpsUrl(asString(row.imgDataSrc)) || normalizeHttpsUrl(asString(row.imgSrc));
    const dims = extractDimensions([
      { style: asString(row.imgStyle), width: asString(row.imgWidth), height: asString(row.imgHeight) },
      { style: asString(row.boxStyle) },
    ]);
    const postedRaw = asString(row.postedText) || gl5Divs.find((t) => /\d{4}-\d{2}-\d{2}/.test(t)) || "";

    out.push({
      gid: ids.gid,
      token: ids.token,
      url,
      title,
      coverUrl,
      coverWidth: dims?.width ?? DEFAULT_EH_COVER_WIDTH,
      coverHeight: dims?.height ?? DEFAULT_EH_COVER_HEIGHT,
      category: asString(row.category) || "Misc",
      uploader: asString(row.uploader) || null,
      postedAt: parseEhDateToIso(postedRaw),
      rating: parseRatingFromStyle(asString(row.ratingStyle)),
      pages: parsePagesNumber(gl5Divs),
      language: extractLanguageFromTags(tags),
      favoriteSlot: parseFavoriteSlotFromStyle(asString(row.postedStyle)),
      tags,
    });
  }
  return out;
}

async function parseExtendedLayout(html: string, baseUrl: string): Promise<ParsedGalleryCard[]> {
  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: ".itg.glte tr",
    fields: {
      hasHeader: { selector: "th", extract: "exists" },
      isAd: { selector: ".itd", extract: "exists" },
      linkUrl: { selector: ".gl2e a[href*='/g/'], .gl1e a[href*='/g/']", extract: "attr", name: "href", absoluteUrl: true },
      glink: { selector: ".glink", extract: "text" },
      imgTitle: { selector: ".gl1e img", extract: "attr", name: "title" },
      imgDataSrc: { selector: ".gl1e img", extract: "attr", name: "data-src", absoluteUrl: true },
      imgSrc: { selector: ".gl1e img", extract: "attr", name: "src", absoluteUrl: true },
      imgStyle: { selector: ".gl1e img", extract: "attr", name: "style" },
      imgWidth: { selector: ".gl1e img", extract: "attr", name: "width" },
      imgHeight: { selector: ".gl1e img", extract: "attr", name: "height" },
      boxStyle: { selector: ".gl1e div", extract: "attr", name: "style" },
      category: { selector: ".gl3e .cn, .gl3e .cs", extract: "text" },
      postedText: { selector: "[id^='posted_']", extract: "text" },
      postedStyle: { selector: "[id^='posted_']", extract: "attr", name: "style" },
      ratingStyle: { selector: ".gl3e .ir, .ir", extract: "attr", name: "style" },
      uploader: { selector: ".gl3e a", extract: "text" },
      infoDivs: { selector: ".gl3e div", all: true, extract: "text" },
      tagRows: {
        selector: ".gl2e table tr",
        all: true,
        fields: {
          ns: { selector: ".tc", extract: "text" },
          vals: { selector: "div", all: true, extract: "text" },
        },
      },
    },
  });

  const out: ParsedGalleryCard[] = [];
  for (const row of rows) {
    if (row.hasHeader || row.isAd) continue;
    const url = asString(row.linkUrl);
    const ids = parseGalleryUrlIds(url);
    if (!ids) continue;

    const tags: string[] = [];
    if (Array.isArray(row.tagRows)) {
      for (const tr of row.tagRows as { ns?: string | null; vals?: string[] }[]) {
        const ns = asString(tr.ns).replace(/:$/, "");
        for (const v of asStringArray(tr.vals)) {
          tags.push(ns ? `${ns}:${v}` : v);
        }
      }
    }
    const infoDivs = asStringArray(row.infoDivs);
    const postedRaw = asString(row.postedText) || infoDivs.find((t) => /\d{4}-\d{2}-\d{2}/.test(t)) || "";
    const dims = extractDimensions([
      { style: asString(row.imgStyle), width: asString(row.imgWidth), height: asString(row.imgHeight) },
      { style: asString(row.boxStyle) },
    ]);

    out.push({
      gid: ids.gid,
      token: ids.token,
      url,
      title: asString(row.glink) || asString(row.imgTitle) || `Gallery ${ids.gid}`,
      coverUrl: normalizeHttpsUrl(asString(row.imgDataSrc)) || normalizeHttpsUrl(asString(row.imgSrc)),
      coverWidth: dims?.width ?? DEFAULT_EH_COVER_WIDTH,
      coverHeight: dims?.height ?? DEFAULT_EH_COVER_HEIGHT,
      category: asString(row.category) || "Misc",
      uploader: asString(row.uploader) || null,
      postedAt: parseEhDateToIso(postedRaw),
      rating: parseRatingFromStyle(asString(row.ratingStyle)),
      pages: parsePagesNumber(infoDivs),
      language: extractLanguageFromTags(tags),
      favoriteSlot: parseFavoriteSlotFromStyle(asString(row.postedStyle)),
      tags,
    });
  }
  return out;
}

async function parseCompactLayout(html: string, baseUrl: string): Promise<ParsedGalleryCard[]> {
  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: ".itg.gltc tr, table.itg tr",
    fields: {
      hasHeader: { selector: "th", extract: "exists" },
      isAd: { selector: ".itd", extract: "exists" },
      linkUrl: { selector: ".gl3c a[href*='/g/'], a[href*='/g/']", extract: "attr", name: "href", absoluteUrl: true },
      glink: { selector: ".gl3c .glink, .glink", extract: "text" },
      imgTitle: { selector: ".glthumb img, img", extract: "attr", name: "title" },
      imgDataSrc: { selector: ".glthumb img, img", extract: "attr", name: "data-src", absoluteUrl: true },
      imgSrc: { selector: ".glthumb img, img", extract: "attr", name: "src", absoluteUrl: true },
      imgStyle: { selector: ".glthumb img, img", extract: "attr", name: "style" },
      imgWidth: { selector: ".glthumb img, img", extract: "attr", name: "width" },
      imgHeight: { selector: ".glthumb img, img", extract: "attr", name: "height" },
      boxStyle: { selector: ".glthumb div", extract: "attr", name: "style" },
      category: { selector: ".gl1c .cn, .gl1c .cs, .cn, .cs", extract: "text" },
      postedText: { selector: "[id^='posted_']", extract: "text" },
      postedStyle: { selector: "[id^='posted_']", extract: "attr", name: "style" },
      gl2Divs: { selector: ".gl2c div", all: true, extract: "text" },
      ratingStyle: { selector: ".gl2c .ir, .ir", extract: "attr", name: "style" },
      uploader: { selector: ".gl4c a", extract: "text" },
      gl4Divs: { selector: ".gl4c div", all: true, extract: "text" },
      tagTitles: { selector: ".gl3c .gt, .gl3c .gtl, .gl3c .gtw", all: true, extract: "attr", name: "title" },
    },
  });

  const out: ParsedGalleryCard[] = [];
  for (const row of rows) {
    if (row.hasHeader || row.isAd) continue;
    const url = asString(row.linkUrl);
    const ids = parseGalleryUrlIds(url);
    if (!ids) continue;

    const tags = asStringArray(row.tagTitles);
    const gl2Divs = asStringArray(row.gl2Divs);
    const gl4Divs = asStringArray(row.gl4Divs);
    const postedRaw = asString(row.postedText) || gl2Divs.find((t) => /\d{4}-\d{2}-\d{2}/.test(t)) || "";
    const dims = extractDimensions([
      { style: asString(row.imgStyle), width: asString(row.imgWidth), height: asString(row.imgHeight) },
      { style: asString(row.boxStyle) },
    ]);

    out.push({
      gid: ids.gid,
      token: ids.token,
      url,
      title: asString(row.glink) || asString(row.imgTitle) || `Gallery ${ids.gid}`,
      coverUrl: normalizeHttpsUrl(asString(row.imgDataSrc)) || normalizeHttpsUrl(asString(row.imgSrc)),
      coverWidth: dims?.width ?? DEFAULT_EH_COVER_WIDTH,
      coverHeight: dims?.height ?? DEFAULT_EH_COVER_HEIGHT,
      category: asString(row.category) || "Misc",
      uploader: asString(row.uploader) || null,
      postedAt: parseEhDateToIso(postedRaw),
      rating: parseRatingFromStyle(asString(row.ratingStyle)),
      pages: parsePagesNumber(gl4Divs),
      language: extractLanguageFromTags(tags),
      favoriteSlot: parseFavoriteSlotFromStyle(asString(row.postedStyle)),
      tags,
    });
  }
  return out;
}

async function parseMinimalLayout(html: string, baseUrl: string): Promise<ParsedGalleryCard[]> {
  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: ".itg.gltm tr",
    fields: {
      hasHeader: { selector: "th", extract: "exists" },
      isAd: { selector: ".itd", extract: "exists" },
      linkUrl: { selector: ".gl3m a[href*='/g/'], a[href*='/g/']", extract: "attr", name: "href", absoluteUrl: true },
      glink: { selector: ".gl3m .glink, .glink", extract: "text" },
      imgTitle: { selector: ".glthumb img, img", extract: "attr", name: "title" },
      imgDataSrc: { selector: ".glthumb img, img", extract: "attr", name: "data-src", absoluteUrl: true },
      imgSrc: { selector: ".glthumb img, img", extract: "attr", name: "src", absoluteUrl: true },
      imgStyle: { selector: ".glthumb img, img", extract: "attr", name: "style" },
      imgWidth: { selector: ".glthumb img, img", extract: "attr", name: "width" },
      imgHeight: { selector: ".glthumb img, img", extract: "attr", name: "height" },
      boxStyle: { selector: ".glthumb div", extract: "attr", name: "style" },
      category: { selector: ".gl1m .cn, .gl1m .cs", extract: "text" },
      postedText: { selector: "[id^='posted_']", extract: "text" },
      postedStyle: { selector: "[id^='posted_']", extract: "attr", name: "style" },
      ratingStyle: { selector: ".gl2m .ir, .ir", extract: "attr", name: "style" },
      uploader: { selector: ".gl4m a", extract: "text" },
      pagesText: { selector: ".gl5m", extract: "text" },
      tagTitles: { selector: ".gt, .gtl, .gtw", all: true, extract: "attr", name: "title" },
    },
  });

  const out: ParsedGalleryCard[] = [];
  for (const row of rows) {
    if (row.hasHeader || row.isAd) continue;
    const url = asString(row.linkUrl);
    const ids = parseGalleryUrlIds(url);
    if (!ids) continue;

    const tags = asStringArray(row.tagTitles);
    const dims = extractDimensions([
      { style: asString(row.imgStyle), width: asString(row.imgWidth), height: asString(row.imgHeight) },
      { style: asString(row.boxStyle) },
    ]);
    out.push({
      gid: ids.gid,
      token: ids.token,
      url,
      title: asString(row.glink) || asString(row.imgTitle) || `Gallery ${ids.gid}`,
      coverUrl: normalizeHttpsUrl(asString(row.imgDataSrc)) || normalizeHttpsUrl(asString(row.imgSrc)),
      coverWidth: dims?.width ?? DEFAULT_EH_COVER_WIDTH,
      coverHeight: dims?.height ?? DEFAULT_EH_COVER_HEIGHT,
      category: asString(row.category) || "Misc",
      uploader: asString(row.uploader) || null,
      postedAt: parseEhDateToIso(asString(row.postedText)),
      rating: parseRatingFromStyle(asString(row.ratingStyle)),
      pages: parsePagesNumber([asString(row.pagesText)]),
      language: extractLanguageFromTags(tags),
      favoriteSlot: parseFavoriteSlotFromStyle(asString(row.postedStyle)),
      tags,
    });
  }
  return out;
}

export async function parseFavoriteCategoryNames(
  html: string,
): Promise<{ names: string[]; counts: number[] } | null> {
  const rows = await flare.html.query({
    html,
    selector: ".fp:not(.fps)",
    fields: {
      divs: { selector: "div", all: true, extract: "text" },
    },
  });
  if (!rows.length) return null;

  const names: string[] = [];
  const counts: number[] = [];
  for (let i = 0; i < Math.min(10, rows.length); i += 1) {
    const divs = Array.isArray(rows[i].divs) ? (rows[i].divs as string[]) : [];
    const countVal = Number(asString(divs[0]));
    const nameVal = asString(divs[2]) || asString(divs[divs.length - 1]) || `Favorites ${i}`;
    names.push(nameVal);
    counts.push(Number.isFinite(countVal) ? countVal : 0);
  }
  while (names.length < 10) {
    names.push(`Favorites ${names.length}`);
    counts.push(0);
  }
  return { names, counts };
}

export function formatGallerySummaryLine(card: {
  category: string;
  pages: number | null;
  rating: number | null;
  language: string | null;
}): string {
  const parts: string[] = [card.category || "Misc"];
  if (card.pages !== null && card.pages > 0) parts.push(`${card.pages}P`);
  if (card.rating !== null) parts.push(`★${card.rating.toFixed(1)}`);
  if (card.language) parts.push(card.language);
  return parts.join(" · ");
}

export function mapGalleryCardToPost(
  card: ParsedGalleryCard,
  context: PluginInvocationContextV1,
  credential: EhCredential | null,
  options: EhOptions,
): PostV1 {
  const host = extractHostFromOrigin(context.origin);
  const key: EntityKeyV1 = { id: `${card.gid}/${card.token}`, host };
  const summary = formatGallerySummaryLine(card);
  const media: MediaV1[] = [];
  if (card.coverUrl) {
    const customHeaders = buildMediaCustomHeaders(card.coverUrl, context.origin, credential, options);
    media.push({
      id: `cover-${card.gid}`,
      type: "image",
      url: card.coverUrl,
      width: card.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
      height: card.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
      ...(customHeaders ? { customHeaders } : {}),
    });
  }

  const author: ProfileV1 | undefined = card.uploader
    ? {
        key: { id: `uploader:${card.uploader}`, host },
        handle: card.uploader,
        displayName: card.uploader,
        url: `${context.origin}/uploader/${encodeURIComponent(card.uploader)}`,
      }
    : undefined;

  const isBookmarked = card.favoriteSlot !== null;
  const actions: ActionDescriptorV1[] | undefined =
    context.scope === "account"
      ? [
          {
            action: isBookmarked ? "Unbookmark" : "Bookmark",
            active: isBookmarked,
            enabled: true,
            actionToken: `${card.gid}/${card.token}`,
          },
        ]
      : undefined;

  return {
    key,
    ...(author ? { author } : {}),
    createdAt: card.postedAt,
    content: { format: "plain", value: `${card.title}\n${summary}` },
    detailType: "manga",
    showGalleryContent: true,
    url: `${context.origin}/g/${card.gid}/${card.token}/`,
    ...(media.length ? { media } : {}),
    ...(actions ? { actions } : {}),
  };
}
