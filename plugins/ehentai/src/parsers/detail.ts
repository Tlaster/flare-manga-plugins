import { buildMediaCustomHeaders, extractHostFromOrigin } from "../http";
import {
  EhCredential,
  EhOptions,
  ParsedCommentEntry,
  ParsedGalleryDetail,
  ParsedGalleryVersion,
  ParsedTagGroup,
  ParsedThumbEntry,
} from "../types";
import {
  DEFAULT_EH_COVER_HEIGHT,
  DEFAULT_EH_COVER_WIDTH,
  extractDimensions,
  formatGallerySummaryLine,
  normalizeHttpsUrl,
  parseEhDateToIso,
  parseGalleryUrlIds,
} from "./list";

const MONTHS: Record<string, string> = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((s) => s.trim());
}

export function isContentWarningPage(html: string): boolean {
  return (
    html.includes("Content Warning") &&
    (html.includes("Offensive For Everyone") || html.includes("Never Warn Me Again") || html.includes("nw=session"))
  );
}

export function parseCommentDateToIso(raw: string): string {
  const m = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4}),\s*(\d{2}):(\d{2})/.exec(raw);
  if (m) {
    const day = m[1].padStart(2, "0");
    const month = MONTHS[m[2].toLowerCase()];
    if (month) {
      return `${m[3]}-${month}-${day}T${m[4]}:${m[5]}:00Z`;
    }
  }
  return parseEhDateToIso(raw);
}

function parseSinglePageHref(href: string): { ptoken: string; gid: string; pageNum: number } | null {
  const m = /\/s\/([0-9a-f]+)\/(\d+)-(\d+)/i.exec(href);
  if (!m) return null;
  const pageNum = Number(m[3]);
  if (!Number.isFinite(pageNum) || pageNum < 1) return null;
  return { ptoken: m[1].toLowerCase(), gid: m[2], pageNum };
}

function isSpriteThumb(imgSrc: string | null, divStyle: string): boolean {
  if (divStyle && /background\s*:/i.test(divStyle) && /url\(/i.test(divStyle)) {
    return true;
  }
  if (!imgSrc) return true;
  if (/blank\.gif(?:[?#]|$)/i.test(imgSrc)) return true;
  return false;
}

export async function parseGalleryThumbnailsHtml(html: string, baseUrl: string): Promise<ParsedThumbEntry[]> {
  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: "#gdt a[href*='/s/']",
    fields: {
      href: { extract: "attr", name: "href", absoluteUrl: true },
      imgDataSrc: { selector: "img", extract: "attr", name: "data-src", absoluteUrl: true },
      imgSrc: { selector: "img", extract: "attr", name: "src", absoluteUrl: true },
      divStyle: { selector: "div", extract: "attr", name: "style" },
    },
  });

  const byPage = new Map<number, ParsedThumbEntry>();
  for (const row of rows) {
    const href = asString(row.href);
    const parsed = parseSinglePageHref(href);
    if (!parsed) continue;
    const rawImg = normalizeHttpsUrl(asString(row.imgDataSrc)) || normalizeHttpsUrl(asString(row.imgSrc));
    const divStyle = asString(row.divStyle);
    const previewUrl = isSpriteThumb(rawImg, divStyle) ? null : rawImg;
    byPage.set(parsed.pageNum, {
      pageNum: parsed.pageNum,
      ptoken: parsed.ptoken,
      previewUrl,
    });
  }

  return Array.from(byPage.values()).sort((a, b) => a.pageNum - b.pageNum);
}

export async function parseGalleryCommentsHtml(
  html: string,
  baseUrl = "https://e-hentai.org/",
): Promise<{ comments: ParsedCommentEntry[]; hasMoreComments: boolean }> {
  const meta = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      moreLink: { selector: "#chd a[href*='hc=1']", extract: "exists" },
    },
  });

  const rows = await flare.html.query({
    html,
    baseUrl,
    selector: "#cdiv .c1",
    fields: {
      anchorName: { selector: "a[name]", extract: "attr", name: "name" },
      headerText: { selector: ".c3", extract: "text" },
      author: { selector: ".c3 a", extract: "text" },
      uploaderLabel: { selector: ".c4", extract: "text" },
      score: { selector: ".c5 span", extract: "text" },
      bodyId: { selector: ".c6", extract: "attr", name: "id" },
      bodyHtml: { selector: ".c6", extract: "html" },
    },
  });

  const comments: ParsedCommentEntry[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const bodyHtml = asString(row.bodyHtml);
    if (!bodyHtml) continue;
    const id = asString(row.anchorName) || asString(row.bodyId) || `idx-${i}`;
    const author = asString(row.author) || "Anonymous";
    const headerText = asString(row.headerText);
    const uploaderLabel = asString(row.uploaderLabel);
    const isUploader = /uploader/i.test(uploaderLabel);
    const score = asString(row.score) || null;
    comments.push({
      id,
      author,
      postedAt: parseCommentDateToIso(headerText),
      score,
      isUploader,
      bodyHtml,
    });
  }

  return {
    comments,
    hasMoreComments: Boolean(meta.moreLink),
  };
}

async function parseNewerVersionsFromGndHtml(gndHtml: string): Promise<ParsedGalleryVersion[]> {
  if (!gndHtml) return [];
  const versions: ParsedGalleryVersion[] = [];
  const re =
    /<a\b[^>]*href=(?:"([^"]*\/g\/(\d+)\/([0-9a-f]+)\/?[^"]*)"|'([^']*\/g\/(\d+)\/([0-9a-f]+)\/?[^']*)')[^>]*>([\s\S]*?)<\/a>(?:\s*,\s*added\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}))?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(gndHtml)) !== null) {
    const gid = m[2] || m[5];
    const token = (m[3] || m[6] || "").toLowerCase();
    const rawTitle = m[7].replace(/<[^>]+>/g, "").trim();
    const title = rawTitle ? (await flare.html.decodeEntities(rawTitle)).trim() : `Gallery ${gid}`;
    versions.push({
      gid,
      token,
      title: title || `Gallery ${gid}`,
      postedAt: parseEhDateToIso(m[8] || ""),
    });
  }
  return versions;
}

function escapeAttrValue(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function sanitizeRichTextUrl(raw: string | null | undefined, origin: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
  let candidate = trimmed;
  if (candidate.startsWith("//")) {
    candidate = `https:${candidate}`;
  } else if (candidate.startsWith("/")) {
    candidate = `${origin}${candidate}`;
  } else if (/^http:\/\//i.test(candidate)) {
    candidate = `https://${candidate.slice("http://".length)}`;
  }
  if (!/^https:\/\//i.test(candidate)) return null;
  const authorityPart = candidate.slice("https://".length).split(/[/?#]/)[0];
  if (!authorityPart || authorityPart.includes("@")) return null;
  if (!/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(authorityPart)) return null;
  return candidate;
}

function extractAttrFromTagAttrs(attrsText: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const m = re.exec(attrsText);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? null;
}

export function sanitizeCommentHtml(html: string, origin: string): string {
  // 1. Normalize line endings before tag/whitespace cleanup
  let out = html.replace(/\r\n?/g, "\n");

  // 2. Rewrite/drop <img> tags with non-HTTPS or credentialed src
  out = out.replace(/<img\b([^>]*?)\/?>/gi, (_whole, attrs: string) => {
    const rawSrc = extractAttrFromTagAttrs(attrs, "src");
    const safeSrc = sanitizeRichTextUrl(rawSrc, origin);
    if (!safeSrc) return "";
    return `<img src="${escapeAttrValue(safeSrc)}" />`;
  });

  // 3. Rewrite/unwrap <a> tags with non-HTTPS, relative, mailto:, javascript:, or credentialed href
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_whole, attrs: string, inner: string) => {
    const rawHref = extractAttrFromTagAttrs(attrs, "href");
    const safeHref = sanitizeRichTextUrl(rawHref, origin);
    if (!safeHref) return inner;
    return `<a href="${escapeAttrValue(safeHref)}">${inner}</a>`;
  });

  // 4. Drop any <emoji> tags with unsafe target
  out = out.replace(/<emoji\b([^>]*?)\/?>/gi, (_whole, attrs: string) => {
    const rawTarget = extractAttrFromTagAttrs(attrs, "target");
    const safeTarget = sanitizeRichTextUrl(rawTarget, origin);
    if (!safeTarget) return "";
    return `<emoji target="${escapeAttrValue(safeTarget)}" />`;
  });

  // 5. Strip HTML serializer pretty-print newlines around <br> and block boundaries.
  // Host `flare.html.query({ extract: "html" })` uses Ksoup's default pretty-printer,
  // emitting `\n<br>\n` (or `\n <br>` inside inline tags). Host's RichText HTML mapper
  // preserves raw TextNode `\n` via `getWholeText()` AND maps `<br>` to `\n`,
  // which otherwise expands one `<br />` into 3 newlines and `<br /><br />` into 5 newlines.
  out = out.replace(/(?:[ \t]*\n[ \t]*)*<br\b[^>]*\/?>(?:[ \t]*\n[ \t]*)*/gi, "<br />");
  out = out.replace(
    /[ \t]*\n[ \t]*(?=<\/?(?:p|div|blockquote|li|ul|ol|h[1-6]|figure|figcaption|center)\b)/gi,
    "",
  );
  out = out.replace(
    /(<\/?(?:p|div|blockquote|li|ul|ol|h[1-6]|figure|figcaption|center)\b[^>]*>)[ \t]*\n[ \t]*/gi,
    "$1",
  );
  out = out.replace(/[ \t]*\n[ \t]*/g, " ");
  out = out.trim().replace(/^(?:<br \/>)+|(?:<br \/>)+$/g, "").trim();

  return out;
}

export async function parseGalleryDetailHtml(
  html: string,
  gid: string,
  token: string,
  baseUrl: string,
): Promise<ParsedGalleryDetail> {
  const extracted = await flare.html.extract({
    html,
    baseUrl,
    spec: {
      titleEn: { selector: "#gn", extract: "text" },
      titleJp: { selector: "#gj", extract: "text" },
      coverStyle: { selector: "#gd1 div", extract: "attr", name: "style" },
      category: { selector: "#gdc .cs, .cs", extract: "text" },
      uploader: { selector: "#gdn a, #gdn", extract: "text" },
      ratingLabel: { selector: "#rating_label", extract: "text" },
      ratingCount: { selector: "#rating_count", extract: "text" },
      favText: { selector: "#favoritelink", extract: "text" },
      favIconStyle: { selector: "#fav .i", extract: "attr", name: "style" },
      gndHtml: { selector: "#gnd", extract: "html" },
      metaRows: {
        selector: "#gdd tr",
        all: true,
        fields: {
          label: { selector: ".gdt1", extract: "text" },
          value: { selector: ".gdt2", extract: "text" },
          linkHref: { selector: ".gdt2 a", extract: "attr", name: "href", absoluteUrl: true },
        },
      },
      tagRows: {
        selector: "#taglist tr",
        all: true,
        fields: {
          ns: { selector: ".tc", extract: "text" },
          tags: { selector: "td a", all: true, extract: "text" },
        },
      },
    },
  });

  const titleEn = asString(extracted.titleEn);
  if (!titleEn) {
    throw flare.error({
      code: "InvalidResponse",
      message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
    });
  }
  const titleJp = asString(extracted.titleJp) || null;

  const coverStyle = asString(extracted.coverStyle);
  const coverMatch = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i.exec(coverStyle);
  const coverUrl = normalizeHttpsUrl(coverMatch ? coverMatch[1] : null);
  const coverDims = extractDimensions([{ style: coverStyle }]);

  let postedAt = "1970-01-01T00:00:00Z";
  let parentUrl: string | null = null;
  let visible: string | null = null;
  let language: string | null = null;
  let fileSize: string | null = null;
  let totalCount = 0;
  let favoritesCount: number | null = null;

  if (Array.isArray(extracted.metaRows)) {
    for (const row of extracted.metaRows as { label?: string | null; value?: string | null; linkHref?: string | null }[]) {
      const label = asString(row.label).replace(/:$/, "").toLowerCase();
      const val = asString(row.value);
      if (!label || !val) continue;
      if (label === "posted") {
        postedAt = parseEhDateToIso(val);
      } else if (label === "parent" && val.toLowerCase() !== "none") {
        parentUrl = normalizeHttpsUrl(asString(row.linkHref));
      } else if (label === "visible") {
        visible = val;
      } else if (label === "language") {
        language = val.replace(/\s*TR$/i, "").trim() || null;
      } else if (label === "file size") {
        fileSize = val;
      } else if (label === "length") {
        const m = /(\d+)/.exec(val);
        if (m) totalCount = Number(m[1]);
      } else if (label === "favorited") {
        const m = /(\d+)/.exec(val);
        if (m) favoritesCount = Number(m[1]);
      }
    }
  }

  const ratingLabel = asString(extracted.ratingLabel);
  const ratingMatch = /([0-9]+(?:\.[0-9]+)?)/.exec(ratingLabel);
  const rating = ratingMatch ? Number(ratingMatch[1]) : null;
  const ratingCountNum = Number(asString(extracted.ratingCount));
  const ratingCount = Number.isFinite(ratingCountNum) && ratingCountNum > 0 ? ratingCountNum : null;

  const favText = asString(extracted.favText);
  const favIconStyle = asString(extracted.favIconStyle);
  const isFavorited =
    Boolean(favText && !/^add to favorites$/i.test(favText)) ||
    (Boolean(favIconStyle) && !/background-image\s*:\s*none/i.test(favIconStyle) && /background-position/i.test(favIconStyle));
  const favoriteSlotName = isFavorited && favText ? favText : null;

  const tagGroups: ParsedTagGroup[] = [];
  if (Array.isArray(extracted.tagRows)) {
    for (const row of extracted.tagRows as { ns?: string | null; tags?: string[] }[]) {
      const ns = asString(row.ns).replace(/:$/, "").toLowerCase() || "misc";
      const tags = asStringArray(row.tags);
      if (tags.length) {
        tagGroups.push({ namespace: ns, tags });
      }
    }
  }

  const page0Thumbs = await parseGalleryThumbnailsHtml(html, baseUrl);
  if (totalCount <= 0 && page0Thumbs.length > 0) {
    totalCount = page0Thumbs[page0Thumbs.length - 1].pageNum;
  }

  const { comments, hasMoreComments } = await parseGalleryCommentsHtml(html, baseUrl);
  const newerVersions = await parseNewerVersionsFromGndHtml(asString(extracted.gndHtml));

  return {
    gid,
    token,
    url: baseUrl,
    titleEn,
    titleJp,
    coverUrl,
    coverWidth: coverDims?.width ?? DEFAULT_EH_COVER_WIDTH,
    coverHeight: coverDims?.height ?? DEFAULT_EH_COVER_HEIGHT,
    category: asString(extracted.category) || "Misc",
    uploader: asString(extracted.uploader) || null,
    postedAt,
    parentUrl,
    visible,
    language,
    fileSize,
    totalCount: Math.max(1, totalCount),
    favoritesCount,
    rating,
    ratingCount,
    isFavorited,
    favoriteSlotName,
    tagGroups,
    newerVersions,
    page0Thumbs,
    comments,
    hasMoreComments,
  };
}

function selectPrimaryTitle(detail: ParsedGalleryDetail, options: EhOptions): { primary: string; alt: string[] } {
  if (options.preferJapaneseTitle && detail.titleJp) {
    return { primary: detail.titleJp, alt: detail.titleEn !== detail.titleJp ? [detail.titleEn] : [] };
  }
  return {
    primary: detail.titleEn,
    alt: detail.titleJp && detail.titleJp !== detail.titleEn ? [detail.titleJp] : [],
  };
}

export function mapGalleryDetailToManga(
  detail: ParsedGalleryDetail,
  context: PluginInvocationContextV1,
  credential: EhCredential | null,
  options: EhOptions,
): MangaV1 {
  const host = extractHostFromOrigin(context.origin);
  const key: EntityKeyV1 = { id: `${detail.gid}/${detail.token}`, host };
  const { primary, alt } = selectPrimaryTitle(detail, options);

  const coverCustomHeaders = detail.coverUrl
    ? buildMediaCustomHeaders(detail.coverUrl, context.origin, credential, options)
    : undefined;
  const cover: (MediaV1 & { type: "image" }) | undefined = detail.coverUrl
    ? {
        id: `cover-${detail.gid}`,
        type: "image",
        url: detail.coverUrl,
        width: detail.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
        height: detail.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
        ...(coverCustomHeaders ? { customHeaders: coverCustomHeaders } : {}),
      }
    : undefined;

  const author: ProfileV1 | undefined = detail.uploader
    ? {
        key: { id: `uploader:${detail.uploader}`, host },
        handle: detail.uploader,
        displayName: detail.uploader,
        url: `${context.origin}/uploader/${encodeURIComponent(detail.uploader)}`,
      }
    : undefined;

  const artists =
    detail.tagGroups.find((g) => g.namespace === "artist")?.tags ?? [];
  const authors = detail.uploader ? [detail.uploader] : [];

  const infoLines: string[] = [
    formatGallerySummaryLine({
      category: detail.category,
      pages: detail.totalCount,
      rating: detail.rating,
      language: detail.language,
    }),
  ];
  if (detail.fileSize) infoLines.push(`Size: ${detail.fileSize}`);
  if (detail.favoritesCount !== null) {
    const slotSuffix = detail.favoriteSlotName ? ` (${detail.favoriteSlotName})` : "";
    infoLines.push(`Favorited: ${detail.favoritesCount}${slotSuffix}`);
  }
  if (detail.ratingCount !== null) infoLines.push(`Ratings: ${detail.ratingCount}`);
  if (detail.parentUrl) {
    const parentIds = parseGalleryUrlIds(detail.parentUrl);
    if (parentIds) infoLines.push(`Parent: #${parentIds.gid}`);
  }

  const tagGroups: MangaTagGroupV1[] = detail.tagGroups.map((group) => ({
    id: group.namespace,
    title: { value: group.namespace },
    tags: group.tags.map((tag) => ({
      name: tag,
      target: {
        type: "timelinePage",
        pageId: "tag",
        title: { value: `${group.namespace}:${tag}` },
        parameters: { namespace: group.namespace, tag },
        display: "Grid",
      },
    })),
  }));

  const chapters: MangaChapterV1[] = [];
  if (detail.newerVersions.length > 0) {
    chapters.push({
      id: `${detail.gid}/${detail.token}`,
      title: `v1: ${primary}`,
      subtitle: `${detail.totalCount} pages`,
      uploadedAt: detail.postedAt,
      url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
    });
    for (let i = 0; i < detail.newerVersions.length; i += 1) {
      const ver = detail.newerVersions[i];
      chapters.push({
        id: `${ver.gid}/${ver.token}`,
        title: `v${i + 2}: ${ver.title}`,
        uploadedAt: ver.postedAt,
        url: `${context.origin}/g/${ver.gid}/${ver.token}/`,
      });
    }
  } else {
    chapters.push({
      id: `${detail.gid}/${detail.token}`,
      title: primary,
      subtitle: `${detail.totalCount} pages`,
      uploadedAt: detail.postedAt,
      url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
    });
  }

  const actions: ActionDescriptorV1[] | undefined =
    context.scope === "account"
      ? [
          {
            action: detail.isFavorited ? "Unbookmark" : "Bookmark",
            active: detail.isFavorited,
            enabled: true,
            ...(detail.favoritesCount !== null ? { count: detail.favoritesCount } : {}),
            actionToken: `${detail.gid}/${detail.token}`,
          },
        ]
      : undefined;

  return {
    key,
    title: primary,
    ...(alt.length ? { altTitles: alt } : {}),
    ...(cover ? { cover } : {}),
    ...(author ? { author } : {}),
    ...(authors.length ? { authors } : {}),
    ...(artists.length ? { artists } : {}),
    status: "completed",
    content: { format: "plain", value: infoLines.join("\n") },
    url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
    updatedAt: detail.postedAt,
    readingDirection: options.readingDirection,
    ...(tagGroups.length ? { tagGroups } : {}),
    chapters,
    ...(actions ? { actions } : {}),
  };
}

export function mapGalleryDetailToPost(
  detail: ParsedGalleryDetail,
  context: PluginInvocationContextV1,
  credential: EhCredential | null,
  options: EhOptions,
): PostV1 {
  const host = extractHostFromOrigin(context.origin);
  const key: EntityKeyV1 = { id: `${detail.gid}/${detail.token}`, host };
  const { primary } = selectPrimaryTitle(detail, options);
  const summary = formatGallerySummaryLine({
    category: detail.category,
    pages: detail.totalCount,
    rating: detail.rating,
    language: detail.language,
  });

  const media: MediaV1[] = [];
  if (detail.coverUrl) {
    const customHeaders = buildMediaCustomHeaders(detail.coverUrl, context.origin, credential, options);
    media.push({
      id: `cover-${detail.gid}`,
      type: "image",
      url: detail.coverUrl,
      width: detail.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
      height: detail.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
      ...(customHeaders ? { customHeaders } : {}),
    });
  }

  const author: ProfileV1 | undefined = detail.uploader
    ? {
        key: { id: `uploader:${detail.uploader}`, host },
        handle: detail.uploader,
        displayName: detail.uploader,
        url: `${context.origin}/uploader/${encodeURIComponent(detail.uploader)}`,
      }
    : undefined;

  const actions: ActionDescriptorV1[] | undefined =
    context.scope === "account"
      ? [
          {
            action: detail.isFavorited ? "Unbookmark" : "Bookmark",
            active: detail.isFavorited,
            enabled: true,
            ...(detail.favoritesCount !== null ? { count: detail.favoritesCount } : {}),
            actionToken: `${detail.gid}/${detail.token}`,
          },
        ]
      : undefined;

  return {
    key,
    ...(author ? { author } : {}),
    createdAt: detail.postedAt,
    content: { format: "plain", value: `${primary}\n${summary}` },
    detailType: "manga",
    showGalleryContent: true,
    url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
    ...(media.length ? { media } : {}),
    ...(actions ? { actions } : {}),
  };
}

export function mapCommentToTimelineItem(
  comment: ParsedCommentEntry,
  gid: string,
  origin: string,
): TimelineItemV1 {
  const host = extractHostFromOrigin(origin);
  const subtitleParts: string[] = [];
  if (comment.isUploader) subtitleParts.push("Uploader");
  if (comment.score) subtitleParts.push(`Score ${comment.score}`);

  const post: PostV1 = {
    key: { id: `comment:${gid}:${comment.id}`, host },
    author: {
      key: { id: `uploader:${comment.author}`, host },
      handle: comment.author,
      displayName: comment.author,
      url: `${origin}/uploader/${encodeURIComponent(comment.author)}`,
    },
    ...(subtitleParts.length ? { authorSubtitle: subtitleParts.join(" · ") } : {}),
    createdAt: comment.postedAt,
    content: { format: "html", value: sanitizeCommentHtml(comment.bodyHtml, origin) },
  };
  return { type: "post", post };
}
