import { fetchManhuaguiHtml, hostOfOrigin } from "./http";
import { loadPluginOptions } from "./options";
import {
  buildMangaPagesResponse,
  buildPageMedia,
  decodePageToken,
  extractChapterId,
  extractComicId,
  parseCatalogListPage,
  parseChapterPayloadFromHtml,
  parseMangaDetailPage,
  parseRankPage,
  parseSearchResultPage,
  pickCdnForAttempt,
} from "./parsers";

function resolvePageNumber(page: PageRequestV1): number | null {
  if (page.direction === "refresh") return 1;
  if (page.direction !== "older") return null;
  if (!page.cursor) return null;
  const parsed = Number.parseInt(page.cursor, 10);
  return Number.isFinite(parsed) && parsed >= 2 ? parsed : null;
}

function buildListUrl(origin: string, feed: string, pageNum: number): { url: string; kind: "list" | "rank" } {
  switch (feed) {
    case "view":
    case "popular":
      return { url: `${origin}/list/view_p${pageNum}.html`, kind: "list" };
    case "update":
    case "latest":
      return { url: `${origin}/list/update_p${pageNum}.html`, kind: "list" };
    case "index":
    case "newest":
      return { url: `${origin}/list/index_p${pageNum}.html`, kind: "list" };
    case "rate":
      return { url: `${origin}/list/rate_p${pageNum}.html`, kind: "list" };
    case "lianzai":
    case "ongoing":
      return { url: `${origin}/list/lianzai/view_p${pageNum}.html`, kind: "list" };
    case "wanjie":
    case "finished":
      return { url: `${origin}/list/wanjie/view_p${pageNum}.html`, kind: "list" };
    case "rank_day":
      return { url: `${origin}/rank/`, kind: "rank" };
    case "rank_week":
      return { url: `${origin}/rank/week.html`, kind: "rank" };
    case "rank_month":
      return { url: `${origin}/rank/month.html`, kind: "rank" };
    case "rank_total":
      return { url: `${origin}/rank/total.html`, kind: "rank" };
    default:
      return { url: `${origin}/list/view_p${pageNum}.html`, kind: "list" };
  }
}

async function loadSearchResults(
  rawQuery: string,
  page: PageRequestV1,
  context: PluginInvocationContextV1,
): Promise<PageV1<TimelineItemV1>> {
  const query = rawQuery.trim();
  if (!query) return { items: [], endReached: true };

  const pageNum = resolvePageNumber(page);
  if (pageNum === null) return { items: [], endReached: true };

  const options = await loadPluginOptions();
  const host = hostOfOrigin(context.origin);

  // Support pasting a direct Manhuagui comic URL in the search box.
  if (pageNum === 1 && /(?:manhuagui|mhgui)\.com\/comic\/\d+/i.test(query)) {
    const directId = extractComicId(query);
    if (directId) {
      const detailUrl = `${context.origin}/comic/${directId}/`;
      const fetched = await fetchManhuaguiHtml(detailUrl, context, options);
      const detail = await parseMangaDetailPage(fetched.html, fetched.url, fetched.origin, host, directId, options);
      const item: TimelineItemV1 = {
        type: "post",
        post: {
          key: detail.key,
          createdAt: detail.updatedAt ?? "2000-01-01T00:00:00Z",
          content: {
            format: "plain",
            value: detail.content?.value ? `${detail.title}\n${detail.content.value}` : detail.title,
          },
          url: detail.url,
          media: detail.cover ? [detail.cover] : undefined,
          detailType: "manga",
          showGalleryContent: true,
        },
      };
      return { items: [item], endReached: true };
    }
  }

  const searchUrl = `${context.origin}/s/${encodeURIComponent(query)}_p${pageNum}.html`;
  const fetched = await fetchManhuaguiHtml(searchUrl, context, options);
  return parseSearchResultPage(fetched.html, fetched.url, fetched.origin, host, pageNum);
}

defineFlareSocialPlugin({
  capabilities: {
    timeline: {
      async page(request, context) {
        const pageNum = resolvePageNumber(request.page);
        if (pageNum === null) return { items: [], endReached: true };

        const feed = request.parameters.feed || request.timelineId;
        const { url, kind } = buildListUrl(context.origin, feed, pageNum);
        if (kind === "rank" && pageNum > 1) {
          return { items: [], endReached: true };
        }

        const options = await loadPluginOptions();
        const host = hostOfOrigin(context.origin);
        const fetched = await fetchManhuaguiHtml(url, context, options);

        return kind === "rank"
          ? parseRankPage(fetched.html, fetched.url, fetched.origin, host)
          : parseCatalogListPage(fetched.html, fetched.url, fetched.origin, host, pageNum);
      },
    },

    timelinePage: {
      async load(request, context) {
        const pageNum = resolvePageNumber(request.page);
        if (pageNum === null) return { items: [], endReached: true };

        if (request.pageId === "list") {
          const rawSlug = (request.page.parameters.slug ?? "").trim().toLowerCase();
          if (!/^[a-z0-9_-]{1,64}$/.test(rawSlug)) {
            throw flare.error({
              code: "Validation",
              message: {
                key: "error.unsupportedPage",
                fallback: "不支持的页面类型：{pageId}",
                args: { pageId: request.pageId },
              },
            });
          }
          const options = await loadPluginOptions();
          const host = hostOfOrigin(context.origin);
          const url = `${context.origin}/list/${rawSlug}/view_p${pageNum}.html`;
          const fetched = await fetchManhuaguiHtml(url, context, options);
          return parseCatalogListPage(fetched.html, fetched.url, fetched.origin, host, pageNum);
        }

        if (request.pageId === "search") {
          const query = request.page.parameters.query ?? "";
          return loadSearchResults(query, request.page, context);
        }

        throw flare.error({
          code: "Unsupported",
          message: {
            key: "error.unsupportedPage",
            fallback: "不支持的页面类型：{pageId}",
            args: { pageId: request.pageId },
          },
        });
      },
    },

    search: {
      async posts(request, context) {
        return loadSearchResults(request.query, request.page, context);
      },

      async discoverPosts(request, context) {
        const pageNum = resolvePageNumber(request.page);
        if (pageNum === null) return { items: [], endReached: true };
        const options = await loadPluginOptions();
        const host = hostOfOrigin(context.origin);
        const fetched = await fetchManhuaguiHtml(`${context.origin}/list/view_p${pageNum}.html`, context, options);
        return parseCatalogListPage(fetched.html, fetched.url, fetched.origin, host, pageNum);
      },

      async searchPage(request, context) {
        if (request.tabId !== "comics") {
          throw flare.error({
            code: "Validation",
            message: {
              key: "error.unsupportedPage",
              fallback: "不支持的页面类型：{pageId}",
              args: { pageId: request.tabId },
            },
          });
        }
        return loadSearchResults(request.query, request.page, context);
      },
    },

    manga: {
      async detail(request, context) {
        const comicId = extractComicId(request.key.id);
        if (!comicId) {
          throw flare.error({
            code: "Validation",
            message: {
              key: "error.invalidManga",
              fallback: "无效的漫画或章节标识",
            },
          });
        }
        const options = await loadPluginOptions();
        const host = hostOfOrigin(context.origin);
        const url = `${context.origin}/comic/${comicId}/`;
        const fetched = await fetchManhuaguiHtml(url, context, options);
        return parseMangaDetailPage(fetched.html, fetched.url, fetched.origin, host, comicId, options);
      },

      async pages(request, context) {
        const comicId = extractComicId(request.key.id);
        const chapterId = extractChapterId(request.chapterId);
        if (!comicId || !chapterId) {
          throw flare.error({
            code: "Validation",
            message: {
              key: "error.invalidManga",
              fallback: "无效的漫画或章节标识",
            },
          });
        }

        const options = await loadPluginOptions();
        const chapterUrl = `${context.origin}/comic/${comicId}/${chapterId}.html`;
        const fetched = await fetchManhuaguiHtml(chapterUrl, context, options, `${context.origin}/comic/${comicId}/`);
        const payload = await parseChapterPayloadFromHtml(fetched.html, fetched.url, options);
        return buildMangaPagesResponse(payload, request.cursor !== undefined);
      },

      async pageImage(request, context) {
        const options = await loadPluginOptions();
        const attempt = request.attempt ?? 0;
        const cdnBase = pickCdnForAttempt(options, request.reason, attempt, request.failedUrl);
        let token = decodePageToken(request.pageToken);

        // On attempt >= 2 after image failure, re-fetch chapter HTML to refresh expired sl (e/m) signature.
        if (request.reason === "imageLoadFailed" && attempt >= 2) {
          const comicId = extractComicId(request.key.id);
          const chapterId = extractChapterId(request.chapterId);
          const pageIndex = Number.parseInt(request.pageId, 10) - 1;
          if (comicId && chapterId && Number.isFinite(pageIndex) && pageIndex >= 0) {
            const chapterUrl = `${context.origin}/comic/${comicId}/${chapterId}.html`;
            const fetched = await fetchManhuaguiHtml(chapterUrl, context, options, `${context.origin}/comic/${comicId}/`);
            const refreshed = await parseChapterPayloadFromHtml(fetched.html, fetched.url, options);
            const refreshedFile = refreshed.files[pageIndex] ?? token.f;
            token = {
              p: refreshed.path,
              f: refreshedFile,
              e: refreshed.e,
              m: refreshed.m,
            };
          }
        }

        return buildPageMedia(request.pageId, context.origin, cdnBase, token);
      },
    },
  },
});
