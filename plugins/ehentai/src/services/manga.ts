import {
  DETAIL_FRESH_TTL_MS,
  galleryCacheKey,
  readGalleryCache,
  readNlToken,
  upsertGalleryCache,
  writeNlToken,
} from "../cache";
import { buildMediaCustomHeaders, ehRequest, readAccountCredential } from "../http";
import { readOptions } from "../options";
import {
  isContentWarningPage,
  mapCommentToTimelineItem,
  mapGalleryDetailToManga,
  mapGalleryDetailToPost,
  parseGalleryCommentsHtml,
  parseGalleryDetailHtml,
  parseGalleryThumbnailsHtml,
} from "../parsers/detail";
import { normalizeHttpsUrl } from "../parsers/list";
import { is509Url, parseImagePageHtml, parseMpvDispatchJson, parseMpvPageHtml } from "../parsers/page";
import {
  API_ORIGIN,
  EX_ORIGIN,
  EhCredential,
  EhOptions,
  GalleryCacheEntry,
  MpvImageItem,
  PageTokenPayload,
  ParsedGalleryDetail,
  ParsedThumbEntry,
} from "../types";

function parseGalleryKeyId(rawId: string): { gid: string; token: string } {
  const m = /^(\d+)\/([0-9a-f]+)$/i.exec((rawId || "").trim());
  if (!m) {
    throw flare.error({
      code: "Validation",
      message: { value: `Invalid gallery key: ${rawId}` },
    });
  }
  return { gid: m[1], token: m[2].toLowerCase() };
}

function galleryDetailUrl(origin: string, gid: string, token: string, pageIndex: number): string {
  // Never append `nw=session` to gallery URLs: E-Hentai responds with HTTP 302 to
  // `/g/{gid}/{token}/` (stripping `?p=N` and `?hc=1`), causing paginated loads to
  // silently return page 0 (`1..pageSize`) and collide with existing page IDs.
  // `Cookie: nw=1` is already attached by `buildRequestCookies()` when bypassContentWarning is on.
  return `${origin}/g/${gid}/${token}/?p=${pageIndex}`;
}

function resolveThumbChunkOffset(
  thumbs: ParsedThumbEntry[] | undefined,
  targetOffset: number,
  totalCount: number,
): number | null {
  if (!thumbs || thumbs.length === 0) return null;
  const firstPageNum = thumbs[0].pageNum;
  if (!Number.isInteger(firstPageNum) || firstPageNum < 1) return null;
  for (let i = 0; i < thumbs.length; i += 1) {
    if (thumbs[i].pageNum !== firstPageNum + i) {
      return null;
    }
  }
  const actualOffset = firstPageNum - 1;
  if (actualOffset + thumbs.length > totalCount) return null;
  if (targetOffset < actualOffset || targetOffset >= actualOffset + thumbs.length) return null;
  return actualOffset;
}

async function fetchGalleryThumbsPage(
  context: PluginInvocationContextV1,
  gid: string,
  token: string,
  galleryPage: number,
): Promise<ParsedThumbEntry[]> {
  const url = galleryDetailUrl(context.origin, gid, token, galleryPage);
  const { response } = await ehRequest(context, { url });
  if (isContentWarningPage(response.body)) {
    throw flare.error({
      code: "Remote",
      message: {
        key: "error.contentWarning",
        fallback: "该画廊包含内容警告，请在插件设置中开启「自动跳过内容警告」",
      },
    });
  }
  return parseGalleryThumbnailsHtml(response.body, `${context.origin}/g/${gid}/${token}/`);
}

async function fetchAndCacheGalleryDetail(
  context: PluginInvocationContextV1,
  gid: string,
  token: string,
  markFresh: boolean,
): Promise<{ detail: ParsedGalleryDetail; credential: EhCredential | null; options: EhOptions }> {
  const options = await readOptions();
  const url = galleryDetailUrl(context.origin, gid, token, 0);
  const { response, credential } = await ehRequest(context, { url });
  if (isContentWarningPage(response.body)) {
    throw flare.error({
      code: "Remote",
      message: {
        key: "error.contentWarning",
        fallback: "该画廊包含内容警告，请在插件设置中开启「自动跳过内容警告」",
      },
    });
  }
  const canonicalUrl = `${context.origin}/g/${gid}/${token}/`;
  const detail = await parseGalleryDetailHtml(response.body, gid, token, canonicalUrl);
  const cacheKey = galleryCacheKey(context.origin, gid, token);
  const pageSize = detail.page0Thumbs.length > 0 ? detail.page0Thumbs.length : 20;
  const now = Date.now();

  await upsertGalleryCache(cacheKey, (prev) => {
    const pageSizeChanged =
      typeof prev?.pageSize === "number" &&
      detail.page0Thumbs.length > 0 &&
      prev.pageSize !== detail.page0Thumbs.length;
    const thumbsByPage: Record<string, ParsedThumbEntry[]> =
      !pageSizeChanged && prev?.thumbsByPage ? { ...prev.thumbsByPage } : {};
    if (detail.page0Thumbs.length > 0) {
      thumbsByPage["0"] = detail.page0Thumbs;
    }
    const next: GalleryCacheEntry = {
      ...(prev || {}),
      totalCount: detail.totalCount,
      pageSize: prev?.pageSize && detail.page0Thumbs.length === 0 ? prev.pageSize : pageSize,
      thumbsByPage,
      comments: detail.comments,
      hasMoreComments: detail.hasMoreComments,
      updatedAt: now,
    };
    if (markFresh) {
      next.freshDetail = detail;
      next.freshDetailAt = now;
    } else {
      delete next.freshDetail;
      delete next.freshDetailAt;
    }
    return next;
  });

  return { detail, credential, options };
}

function resolveRedirectLocation(rawLocation: string, baseUrl: string): string | null {
  const trimmed = rawLocation.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    const originMatch = /^(https:\/\/[^/?#]+)/i.exec(baseUrl);
    if (!originMatch) return null;
    return `${originMatch[1]}${trimmed}`;
  }
  return normalizeHttpsUrl(trimmed);
}

function bodyContains509(body: string | undefined): boolean {
  if (!body) return false;
  return (
    body.includes("509.gif") ||
    body.includes("You have temporarily reached the limit for how many images")
  );
}

async function resolveOriginalRedirect(
  context: PluginInvocationContextV1,
  fullImgUrl: string,
): Promise<string | null> {
  try {
    const { response } = await ehRequest(context, {
      url: fullImgUrl,
      method: "GET",
      redirect: "manual",
      allowNonHtml: true,
    });
    const loc = response.headers.location?.[0];
    if (loc) {
      if (is509Url(loc)) {
        throw flare.error({
          code: "RateLimited",
          message: {
            key: "error.limit509",
            fallback: "E-Hentai 图像浏览配额已耗尽（509 Image Limit），请稍后重试或在设置中关闭原图",
          },
        });
      }
      const normalized = resolveRedirectLocation(loc, fullImgUrl);
      if (normalized) return normalized;
    }
    if (bodyContains509(response.body)) {
      throw flare.error({
        code: "RateLimited",
        message: {
          key: "error.limit509",
          fallback: "E-Hentai 图像浏览配额已耗尽（509 Image Limit），请稍后重试或在设置中关闭原图",
        },
      });
    }
    return null;
  } catch (err) {
    if (err && typeof err === "object" && (err as { code?: string }).code === "RateLimited") {
      throw err;
    }
    return null;
  }
}

async function loadMpvData(
  context: PluginInvocationContextV1,
  gid: string,
  token: string,
  cacheKey: string,
): Promise<{ mpvKey: string; mpvItems: MpvImageItem[] } | null> {
  try {
    const { response } = await ehRequest(context, { url: `${context.origin}/mpv/${gid}/${token}/` });
    const parsed = parseMpvPageHtml(response.body);
    if (!parsed) {
      await upsertGalleryCache(cacheKey, (prev) => ({
        totalCount: prev?.totalCount ?? 1,
        pageSize: prev?.pageSize ?? 20,
        thumbsByPage: prev?.thumbsByPage ?? {},
        ...(prev || {}),
        mpvUnavailable: true,
        updatedAt: Date.now(),
      }));
      return null;
    }
    const compactItems = parsed.imagelist.map((item) => ({ n: "", k: item.k }));
    await upsertGalleryCache(cacheKey, (prev) => ({
      ...(prev || {}),
      totalCount: compactItems.length,
      pageSize: prev?.pageSize ?? 20,
      thumbsByPage: prev?.thumbsByPage ?? {},
      mpvUnavailable: false,
      mpvKey: parsed.mpvkey,
      mpvItems: compactItems,
      updatedAt: Date.now(),
    }));
    return { mpvKey: parsed.mpvkey, mpvItems: compactItems };
  } catch (err) {
    const code = err && typeof err === "object" ? (err as { code?: string }).code : undefined;
    if (code === "AuthenticationRequired" || code === "ChallengeRequired" || code === "RateLimited") {
      throw err;
    }
    return null;
  }
}

export const mangaService: MangaServiceV1 = {
  async detail(request: EntityRequestV1, context: PluginInvocationContextV1): Promise<MangaV1> {
    const { gid, token } = parseGalleryKeyId(request.key.id);
    const cacheKey = galleryCacheKey(context.origin, gid, token);
    const cached = await readGalleryCache(cacheKey);
    if (
      cached?.freshDetail &&
      typeof cached.freshDetailAt === "number" &&
      Date.now() - cached.freshDetailAt < DETAIL_FRESH_TTL_MS
    ) {
      const options = await readOptions();
      const credSnap = await readAccountCredential(context);
      return mapGalleryDetailToManga(cached.freshDetail, context, credSnap?.credential ?? null, options);
    }

    const { detail, credential, options } = await fetchAndCacheGalleryDetail(context, gid, token, false);
    return mapGalleryDetailToManga(detail, context, credential, options);
  },

  async pages(request: MangaPagesRequestV1, context: PluginInvocationContextV1): Promise<MangaPagesV1> {
    const { gid, token } = parseGalleryKeyId(request.chapterId || request.key.id);
    const options = await readOptions();
    const credSnap = await readAccountCredential(context);
    const credential = credSnap?.credential ?? null;
    const cacheKey = galleryCacheKey(context.origin, gid, token);
    const requestedOffset = typeof request.offset === "number" && request.offset >= 0 ? Math.trunc(request.offset) : 0;
    const requestedLimit =
      typeof request.limit === "number" && request.limit >= 1 ? Math.min(200, Math.trunc(request.limit)) : 40;

    let cached = await readGalleryCache(cacheKey);

    // Path A: MPV mode (opt-in, logged-in account only, transparent fallback if unavailable)
    if (options.useMpv && context.scope === "account" && !cached?.mpvUnavailable) {
      let mpvKey = cached?.mpvKey;
      let mpvItems = cached?.mpvItems;
      if (!mpvKey || !mpvItems || !mpvItems.length) {
        const loaded = await loadMpvData(context, gid, token, cacheKey);
        if (loaded) {
          mpvKey = loaded.mpvKey;
          mpvItems = loaded.mpvItems;
        }
      }
      if (mpvKey && mpvItems && mpvItems.length) {
        const totalCount = mpvItems.length;
        const start = Math.min(requestedOffset, Math.max(0, totalCount - 1));
        const end = Math.min(totalCount, start + requestedLimit);
        const pages: MangaPageV1[] = [];
        for (let i = start; i < end; i += 1) {
          const item = mpvItems[i];
          const pageNum = i + 1;
          const payload: PageTokenPayload = {
            m: "mpv",
            gid,
            token,
            p: pageNum,
            k: item.k,
            mk: mpvKey,
          };
          pages.push({
            id: String(pageNum),
            pageToken: JSON.stringify(payload),
          });
        }
        // Range mode: omit `endReached` (never emit endReached: false without nextCursor)
        return {
          pages,
          offset: start,
          totalCount,
        };
      }
    }

    // Path B: Standard chunked gallery thumbnail pagination
    let didRefreshDetail = false;
    if (!cached || !cached.totalCount || !cached.pageSize || !cached.thumbsByPage?.["0"]?.length) {
      await fetchAndCacheGalleryDetail(context, gid, token, false);
      cached = await readGalleryCache(cacheKey);
      didRefreshDetail = true;
    }

    const loadChunkFromCacheOrRemote = async (): Promise<{
      thumbs: ParsedThumbEntry[];
      actualOffset: number;
      totalCount: number;
    } | null> => {
      const totalCount = Math.max(1, cached?.totalCount ?? 1);
      const pageSize = Math.max(1, cached?.pageSize ?? 20);
      const clampedOffset = Math.min(requestedOffset, Math.max(0, totalCount - 1));
      const galleryPage = Math.floor(clampedOffset / pageSize);

      const cachedThumbs = cached?.thumbsByPage?.[String(galleryPage)];
      const cachedOffset = resolveThumbChunkOffset(cachedThumbs, clampedOffset, totalCount);
      if (cachedThumbs && cachedOffset !== null) {
        return { thumbs: cachedThumbs, actualOffset: cachedOffset, totalCount };
      }

      const fetchedThumbs = await fetchGalleryThumbsPage(context, gid, token, galleryPage);
      const fetchedOffset = resolveThumbChunkOffset(fetchedThumbs, clampedOffset, totalCount);
      if (fetchedOffset === null) {
        return null;
      }

      await upsertGalleryCache(cacheKey, (prev) => ({
        ...(prev || {}),
        totalCount: prev?.totalCount ?? totalCount,
        pageSize: prev?.pageSize ?? pageSize,
        thumbsByPage: {
          ...(prev?.thumbsByPage || {}),
          [String(galleryPage)]: fetchedThumbs,
        },
        updatedAt: Date.now(),
      }));
      return { thumbs: fetchedThumbs, actualOffset: fetchedOffset, totalCount };
    };

    let resolved = await loadChunkFromCacheOrRemote();
    if (!resolved && !didRefreshDetail) {
      // Cached pageSize may have drifted (e.g. user changed E-Hentai thumbnail rows / Hath Perks);
      // recalibrate page 0 once and retry.
      await fetchAndCacheGalleryDetail(context, gid, token, false);
      cached = await readGalleryCache(cacheKey);
      resolved = await loadChunkFromCacheOrRemote();
    }

    if (!resolved) {
      throw flare.error({
        code: "InvalidResponse",
        message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
      });
    }

    const { thumbs, actualOffset, totalCount } = resolved;
    const pages: MangaPageV1[] = thumbs.map((t) => {
      const payload: PageTokenPayload = {
        m: "std",
        gid,
        token,
        p: t.pageNum,
        pt: t.ptoken,
      };
      const thumbHeaders = t.previewUrl
        ? buildMediaCustomHeaders(t.previewUrl, context.origin, credential, options)
        : undefined;
      return {
        id: String(t.pageNum),
        pageToken: JSON.stringify(payload),
        ...(t.previewUrl ? { previewUrl: t.previewUrl } : {}),
        ...(thumbHeaders ? { customHeaders: thumbHeaders } : {}),
      };
    });

    // Range mode: omit `endReached` completely
    return {
      pages,
      offset: actualOffset,
      totalCount,
    };
  },

  async pageImage(request: MangaPageImageRequestV1, context: PluginInvocationContextV1): Promise<MangaPageMediaV1> {
    let payload: PageTokenPayload;
    try {
      payload = JSON.parse(request.pageToken) as PageTokenPayload;
    } catch {
      throw flare.error({ code: "Validation", message: { value: "Invalid pageToken" } });
    }

    const isInitial = request.reason === "initial" || (request.attempt ?? 0) === 0;
    if (isInitial) {
      await writeNlToken(payload.gid, payload.p, null);
    }
    const activeNl = !isInitial && request.reason === "imageLoadFailed"
      ? await readNlToken(payload.gid, payload.p)
      : null;

    const options = await readOptions();

    if (payload.m === "mpv" && payload.k && payload.mk) {
      const apiUrl = context.origin === EX_ORIGIN ? `${EX_ORIGIN}/api.php` : `${API_ORIGIN}/api.php`;
      const callDispatch = async (mpvkey: string, nl: string | null) => {
        const { response, credential } = await ehRequest(context, {
          method: "POST",
          url: apiUrl,
          allowNonHtml: true,
          body: {
            type: "json",
            value: {
              method: "imagedispatch",
              gid: Number(payload.gid),
              page: payload.p,
              imgkey: payload.k!,
              mpvkey,
              nl: nl || "",
            },
          },
        });
        return { parsed: parseMpvDispatchJson(response.body), credential };
      };

      const cacheKey = galleryCacheKey(context.origin, payload.gid, payload.token);
      const cachedMpv = await readGalleryCache(cacheKey);
      const activeMpvKey = cachedMpv?.mpvKey || payload.mk;

      let { parsed, credential } = await callDispatch(activeMpvKey, activeNl);
      if (parsed.error) {
        // Attempt 1 MPV key refresh on expired mpvkey
        const refreshed = await loadMpvData(context, payload.gid, payload.token, cacheKey);
        if (refreshed?.mpvKey && refreshed.mpvKey !== activeMpvKey) {
          ({ parsed, credential } = await callDispatch(refreshed.mpvKey, activeNl));
        }
      }
      if (parsed.error) {
        throw flare.error({ code: "Remote", message: { value: parsed.error } });
      }
      if (parsed.is509) {
        throw flare.error({
          code: "RateLimited",
          message: {
            key: "error.limit509",
            fallback: "E-Hentai 图像浏览配额已耗尽（509 Image Limit），请稍后重试或在设置中关闭原图",
          },
        });
      }
      if (parsed.nlToken) {
        await writeNlToken(payload.gid, payload.p, parsed.nlToken);
      }

      let finalUrl = parsed.imageUrl;
      let usedOriginal = false;
      if (options.loadOriginal && context.scope === "account" && parsed.fullImgPath) {
        const fullUrl = parsed.fullImgPath.startsWith("http")
          ? parsed.fullImgPath
          : `${context.origin}/${parsed.fullImgPath.replace(/^\/+/, "")}`;
        const resolved = await resolveOriginalRedirect(context, fullUrl);
        if (resolved) {
          finalUrl = resolved;
          usedOriginal = true;
        }
      }

      if (!finalUrl) {
        throw flare.error({
          code: "InvalidResponse",
          message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
        });
      }
      const customHeaders = buildMediaCustomHeaders(finalUrl, context.origin, credential, options);
      return {
        id: `${payload.gid}-${payload.p}`,
        type: "image",
        url: finalUrl,
        ...(!usedOriginal && parsed.width && parsed.height ? { width: parsed.width, height: parsed.height } : {}),
        ...(customHeaders ? { customHeaders } : {}),
      };
    }

    // Standard /s/{ptoken}/{gid}-{page} image page resolution
    if (!payload.pt) {
      throw flare.error({ code: "Validation", message: { value: "Missing ptoken in pageToken" } });
    }
    const basePageUrl = `${context.origin}/s/${payload.pt}/${payload.gid}-${payload.p}`;
    const pageUrl = activeNl ? `${basePageUrl}?nl=${encodeURIComponent(activeNl)}` : basePageUrl;

    const { response, credential } = await ehRequest(context, { url: pageUrl });
    const parsed = await parseImagePageHtml(response.body, basePageUrl);
    if (parsed.is509) {
      throw flare.error({
        code: "RateLimited",
        message: {
          key: "error.limit509",
          fallback: "E-Hentai 图像浏览配额已耗尽（509 Image Limit），请稍后重试或在设置中关闭原图",
        },
      });
    }
    if (parsed.nlToken) {
      await writeNlToken(payload.gid, payload.p, parsed.nlToken);
    }

    let finalUrl = parsed.imageUrl;
    let usedOriginal = false;
    if (options.loadOriginal && context.scope === "account" && parsed.fullImgUrl) {
      const resolved = await resolveOriginalRedirect(context, parsed.fullImgUrl);
      if (resolved) {
        finalUrl = resolved;
        usedOriginal = true;
      }
    }

    if (!finalUrl) {
      throw flare.error({
        code: "InvalidResponse",
        message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
      });
    }

    const customHeaders = buildMediaCustomHeaders(finalUrl, context.origin, credential, options);
    return {
      id: `${payload.gid}-${payload.p}`,
      type: "image",
      url: finalUrl,
      ...(!usedOriginal && parsed.width && parsed.height ? { width: parsed.width, height: parsed.height } : {}),
      ...(customHeaders ? { customHeaders } : {}),
    };
  },

  async comments(
    request: EntityPageRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineItemV1>> {
    if (request.page?.direction === "older") {
      return { items: [], endReached: true };
    }
    const { gid, token } = parseGalleryKeyId(request.key.id);
    const cacheKey = galleryCacheKey(context.origin, gid, token);
    const cached = await readGalleryCache(cacheKey);
    if (cached?.comments && !cached.hasMoreComments) {
      return {
        items: cached.comments.map((c) => mapCommentToTimelineItem(c, gid, context.origin)),
        endReached: true,
      };
    }

    const url = `${context.origin}/g/${gid}/${token}/?hc=1`;
    const { response } = await ehRequest(context, { url });
    const { comments } = await parseGalleryCommentsHtml(response.body, `${context.origin}/g/${gid}/${token}/`);
    return {
      items: comments.map((c) => mapCommentToTimelineItem(c, gid, context.origin)),
      endReached: true,
    };
  },
};

export const postService: Partial<PostServiceV1> = {
  async mutate(
    request: MutationRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PostMutationResultV1> {
    if (context.scope !== "account") {
      throw flare.error({
        code: "AuthenticationRequired",
        message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
      });
    }
    if (request.action !== "Bookmark" && request.action !== "Unbookmark") {
      throw flare.error({
        code: "Unsupported",
        message: { value: `Unsupported action: ${request.action}` },
      });
    }

    const { gid, token } = parseGalleryKeyId(request.key.id);
    const options = await readOptions();
    const isAdd = request.action === "Bookmark";
    const popupUrl = `${context.origin}/gallerypopups.php?gid=${encodeURIComponent(gid)}&t=${encodeURIComponent(token)}&act=addfav`;

    const { response } = await ehRequest(context, {
      method: "POST",
      url: popupUrl,
      isWrite: true,
      allowNonHtml: true,
      headers: {
        Referer: `${context.origin}/g/${gid}/${token}/`,
      },
      body: {
        type: "form",
        values: isAdd
          ? {
              favcat: String(options.defaultFavSlot),
              favnote: "",
              apply: "Add to Favorites",
              update: "1",
            }
          : {
              favcat: "favdel",
              favnote: "",
              apply: "Apply Changes",
              update: "1",
            },
      },
    });

    if (response.status !== 200 || response.body.includes("You must be logged in")) {
      throw flare.error({
        code: "AuthenticationRequired",
        message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
      });
    }

    // Refresh authoritative gallery detail once, store 10s fresh cache (for Host refreshManga),
    // and return complete updatedPost so timeline cards sync in place without vanishing.
    const { detail, credential } = await fetchAndCacheGalleryDetail(context, gid, token, true);
    const post = mapGalleryDetailToPost(detail, context, credential, options);
    return { type: "updatedPost", post };
  },
};
