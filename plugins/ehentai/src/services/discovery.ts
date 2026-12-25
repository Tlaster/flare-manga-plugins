import { ehRequest, extractHostFromOrigin, readAccountCredential } from "../http";
import { readCachedFavNames, readOptions, writeCachedFavNames } from "../options";
import { isContentWarningPage, mapGalleryDetailToPost, parseGalleryDetailHtml } from "../parsers/detail";
import { mapGalleryCardToPost, parseFavoriteCategoryNames, parseGalleryListHtml } from "../parsers/list";
import {
  ALL_CATS_MASK,
  API_ORIGIN,
  EH_CATEGORIES,
  EH_ORIGIN,
  EX_ORIGIN,
  FORUMS_ORIGIN,
} from "../types";

function buildQueryString(params: [string, string | undefined | null][]): string {
  const parts: string[] = [];
  for (const [k, v] of params) {
    if (v !== undefined && v !== null && v !== "") {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

function formatTagQuery(namespace: string, tag: string): string {
  const cleanTag = tag.trim().replace(/"/g, "");
  const cleanNs = namespace.trim().toLowerCase();
  const value = /\s/.test(cleanTag) ? `"${cleanTag}$"` : `${cleanTag}$`;
  return cleanNs ? `${cleanNs}:${value}` : value;
}

function formatUploaderQuery(name: string): string {
  const clean = name.trim().replace(/"/g, "");
  return `uploader:"${clean}$"`;
}

function accountStorageKey(context: PluginInvocationContextV1): string {
  return `${extractHostFromOrigin(context.origin)}:${context.accountId || "guest"}`;
}

async function fetchGalleryListPage(
  context: PluginInvocationContextV1,
  url: string,
  opts?: { isToplist?: boolean; currentToplistPage?: number; isSinglePage?: boolean },
): Promise<PageV1<TimelineItemV1>> {
  const { response, credential, options } = await ehRequest(context, {
    url,
    guestForceExtended: context.scope === "guest",
  });
  const parsed = await parseGalleryListHtml(response.body, response.url || url, {
    isToplist: opts?.isToplist,
    currentToplistPage: opts?.currentToplistPage,
  });

  const items: TimelineItemV1[] = parsed.items.map((card) => ({
    type: "post",
    post: mapGalleryCardToPost(card, context, credential, options),
  }));

  if (opts?.isSinglePage || parsed.endReached || !parsed.nextCursor) {
    return { items, endReached: true };
  }
  return {
    items,
    olderCursor: parsed.nextCursor,
    endReached: false,
  };
}

async function fetchDirectGalleryItem(
  context: PluginInvocationContextV1,
  gid: string,
  token: string,
): Promise<PageV1<TimelineItemV1>> {
  const options = await readOptions();
  const detailUrl = `${context.origin}/g/${gid}/${token}/?p=0${options.bypassContentWarning ? "&nw=session" : ""}`;
  const { response, credential } = await ehRequest(context, { url: detailUrl });
  if (isContentWarningPage(response.body)) {
    throw flare.error({
      code: "Remote",
      message: {
        key: "error.contentWarning",
        fallback: "该画廊包含内容警告，请在插件设置中开启「自动跳过内容警告」",
      },
    });
  }
  const detail = await parseGalleryDetailHtml(response.body, gid, token, `${context.origin}/g/${gid}/${token}/`);
  const post = mapGalleryDetailToPost(detail, context, credential, options);
  return {
    items: [{ type: "post", post }],
    endReached: true,
  };
}

export const timelineService = {
  async page(
    request: TimelinePageRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineItemV1>> {
    const options = await readOptions();
    const id = request.timelineId;
    const params = { ...(request.parameters || {}), ...(request.page?.parameters || {}) };
    const cursor = request.page?.direction === "older" ? request.page.cursor : undefined;

    if (id === "popular") {
      return fetchGalleryListPage(context, `${context.origin}/popular`, { isSinglePage: true });
    }

    if (id === "toplist" || params.kind === "toplist" || id.startsWith("toplist_")) {
      const period = params.tl || options.defaultToplistPeriod || "15";
      const pageNum = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
      const url = `${EH_ORIGIN}/toplist.php${buildQueryString([
        ["tl", period],
        ["p", String(pageNum)],
      ])}`;
      return fetchGalleryListPage(context, url, { isToplist: true, currentToplistPage: pageNum });
    }

    if (id === "favorites" || id.startsWith("fav_") || params.kind === "favorites") {
      const favcat = params.favcat ?? (id.startsWith("fav_") ? id.slice(4) : undefined);
      const url = `${context.origin}/favorites.php${buildQueryString([
        ["favcat", favcat],
        ["next", cursor],
      ])}`;
      return fetchGalleryListPage(context, url);
    }

    if (id === "watched" || params.kind === "watched") {
      const url = `${context.origin}/watched${buildQueryString([["next", cursor]])}`;
      return fetchGalleryListPage(context, url);
    }

    if (id.startsWith("cat_") || params.f_cats !== undefined) {
      const fCats = params.f_cats;
      const url = `${context.origin}/${buildQueryString([
        ["f_cats", fCats],
        ["next", cursor],
      ])}`;
      return fetchGalleryListPage(context, url);
    }

    // Default: frontpage
    const url = `${context.origin}/${buildQueryString([
      ["f_cats", options.excludedCats > 0 ? String(options.excludedCats) : undefined],
      ["next", cursor],
    ])}`;
    return fetchGalleryListPage(context, url);
  },
};

export const tabCatalogService = {
  async page(
    _request: PageRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineSectionV1>> {
    const cacheKey = accountStorageKey(context);
    let favNames: string[] | null = null;
    let favCounts: number[] | null = null;

    try {
      const { response } = await ehRequest(context, { url: `${context.origin}/favorites.php` });
      const parsed = await parseFavoriteCategoryNames(response.body);
      if (parsed) {
        favNames = parsed.names;
        favCounts = parsed.counts;
        await writeCachedFavNames(cacheKey, parsed.names);
      }
    } catch {
      favNames = await readCachedFavNames(cacheKey);
    }

    const resolvedNames = favNames ?? Array.from({ length: 10 }, (_, i) => `Favorites ${i}`);

    const accountItems: TimelineDescriptorV1[] = [
      {
        id: "favorites",
        title: { key: "catalog.favorites.all", fallback: "全部收藏" },
        icon: "Bookmark",
        display: "Grid",
        parameters: { kind: "favorites" },
      },
      {
        id: "watched",
        title: { key: "catalog.watched", fallback: "关注列表 (Watched)" },
        icon: "Heart",
        display: "Grid",
        parameters: { kind: "watched" },
      },
      ...resolvedNames.map((name, idx): TimelineDescriptorV1 => {
        const suffix = favCounts && typeof favCounts[idx] === "number" ? ` (${favCounts[idx]})` : "";
        return {
          id: `fav_${idx}`,
          title: { value: `${name}${suffix}` },
          icon: "Bookmark",
          display: "Grid",
          parameters: { kind: "favorites", favcat: String(idx) },
        };
      }),
    ];

    const toplistItems: TimelineDescriptorV1[] = [
      {
        id: "toplist_15",
        title: { key: "catalog.toplist.yesterday", fallback: "昨日排行" },
        icon: "World",
        display: "Grid",
        parameters: { kind: "toplist", tl: "15" },
      },
      {
        id: "toplist_13",
        title: { key: "catalog.toplist.month", fallback: "近一月排行" },
        icon: "World",
        display: "Grid",
        parameters: { kind: "toplist", tl: "13" },
      },
      {
        id: "toplist_12",
        title: { key: "catalog.toplist.year", fallback: "近一年排行" },
        icon: "World",
        display: "Grid",
        parameters: { kind: "toplist", tl: "12" },
      },
      {
        id: "toplist_11",
        title: { key: "catalog.toplist.all", fallback: "历史总榜" },
        icon: "World",
        display: "Grid",
        parameters: { kind: "toplist", tl: "11" },
      },
    ];

    const categoryItems: TimelineDescriptorV1[] = EH_CATEGORIES.map((cat) => ({
      id: `cat_${cat.id}`,
      title: { key: cat.labelKey, fallback: cat.name },
      icon: "Channel",
      display: "Grid",
      parameters: { f_cats: String(ALL_CATS_MASK ^ cat.bit) },
    }));

    return {
      items: [
        {
          id: "account",
          title: { key: "catalog.section.account", fallback: "我的收藏与关注" },
          timelines: { items: accountItems, endReached: true },
        },
        {
          id: "toplists",
          title: { key: "catalog.section.toplists", fallback: "排行榜" },
          timelines: { items: toplistItems, endReached: true },
        },
        {
          id: "categories",
          title: { key: "catalog.section.categories", fallback: "按分类浏览" },
          timelines: { items: categoryItems, endReached: true },
        },
      ],
      endReached: true,
    };
  },
};

export const timelinePageService = {
  async load(
    request: TimelinePageLoadRequestV2,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineItemV1>> {
    const params = request.page?.parameters || {};
    const cursor = request.page?.direction === "older" ? request.page.cursor : undefined;

    if (request.pageId === "tag") {
      const ns = params.namespace || "";
      const tag = params.tag || "";
      if (!tag.trim()) {
        throw flare.error({ code: "Validation", message: { value: "Missing tag parameter" } });
      }
      const query = formatTagQuery(ns, tag);
      const url = `${context.origin}/${buildQueryString([
        ["f_search", query],
        ["next", cursor],
      ])}`;
      return fetchGalleryListPage(context, url);
    }

    if (request.pageId === "category") {
      const fCats = params.f_cats || "0";
      const url = `${context.origin}/${buildQueryString([
        ["f_cats", fCats],
        ["next", cursor],
      ])}`;
      return fetchGalleryListPage(context, url);
    }

    if (request.pageId === "uploader") {
      const uploader = params.uploader || "";
      if (!uploader.trim()) {
        throw flare.error({ code: "Validation", message: { value: "Missing uploader parameter" } });
      }
      const url = `${context.origin}/${buildQueryString([
        ["f_search", formatUploaderQuery(uploader)],
        ["next", cursor],
      ])}`;
      return fetchGalleryListPage(context, url);
    }

    throw flare.error({
      code: "NotFound",
      message: { value: `Unknown timelinePage: ${request.pageId}` },
    });
  },
};

export const searchService = {
  async searchPage(
    request: SearchPageRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineItemV1> | PageV1<ProfileV1>> {
    const rawQuery = (request.query || "").trim();
    const host = extractHostFromOrigin(context.origin);

    if (request.tabId === "uploaders") {
      if (!rawQuery) return { items: [], endReached: true };
      const cleanName = rawQuery.replace(/^uploader:/i, "").replace(/^"|"$/g, "").trim();
      if (!cleanName) return { items: [], endReached: true };
      const profile: ProfileV1 = {
        key: { id: `uploader:${cleanName}`, host },
        handle: cleanName,
        displayName: cleanName,
        url: `${context.origin}/uploader/${encodeURIComponent(cleanName)}`,
      };
      return { items: [profile], endReached: true };
    }

    // Direct gallery URL paste (/g/{gid}/{token})
    const directGallery = /^https?:\/\/(?:g\.)?(?:e-hentai|exhentai)\.org\/g\/(\d+)\/([0-9a-f]+)/i.exec(rawQuery);
    if (directGallery) {
      return fetchDirectGalleryItem(context, directGallery[1], directGallery[2].toLowerCase());
    }

    // Direct single-page URL paste (/s/{ptoken}/{gid}-{page}) -> resolve via api.php gtoken
    const directPage = /^https?:\/\/(?:g\.)?(?:e-hentai|exhentai)\.org\/s\/([0-9a-f]+)\/(\d+)-(\d+)/i.exec(rawQuery);
    if (directPage) {
      const ptoken = directPage[1].toLowerCase();
      const gidNum = Number(directPage[2]);
      const pageNum = Number(directPage[3]);
      const gtokenApiUrl = context.origin === EX_ORIGIN ? `${EX_ORIGIN}/api.php` : `${API_ORIGIN}/api.php`;
      const { response: apiRes } = await ehRequest(context, {
        method: "POST",
        url: gtokenApiUrl,
        allowNonHtml: true,
        body: {
          type: "json",
          value: {
            method: "gtoken",
            pagelist: [[gidNum, ptoken, pageNum]],
          },
        },
      });
      let tokenList: { gid?: number; token?: string }[] = [];
      try {
        const parsed = JSON.parse(apiRes.body) as { tokenlist?: { gid?: number; token?: string }[] };
        tokenList = Array.isArray(parsed.tokenlist) ? parsed.tokenlist : [];
      } catch {
        throw flare.error({
          code: "InvalidResponse",
          message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
        });
      }
      const first = tokenList[0];
      if (!first || typeof first.token !== "string" || !first.token) {
        throw flare.error({
          code: "NotFound",
          message: { key: "error.galleryNotFound", fallback: "画廊不存在或已被移除" },
        });
      }
      return fetchDirectGalleryItem(context, String(first.gid ?? gidNum), first.token.toLowerCase());
    }

    const options = await readOptions();
    const filterId = request.filterId || "default";
    let fSearch = rawQuery;
    let fCats: string | undefined;

    if (filterId === "all") {
      fCats = "0";
    } else if (filterId === "chinese") {
      fSearch = fSearch ? `${fSearch} language:"chinese$"` : 'language:"chinese$"';
      if (options.excludedCats > 0) fCats = String(options.excludedCats);
    } else if (filterId === "default") {
      if (options.excludedCats > 0) fCats = String(options.excludedCats);
    } else {
      const cat = EH_CATEGORIES.find((c) => c.id === filterId);
      if (cat) {
        fCats = String(ALL_CATS_MASK ^ cat.bit);
      } else if (options.excludedCats > 0) {
        fCats = String(options.excludedCats);
      }
    }

    const cursor = request.page?.direction === "older" ? request.page.cursor : undefined;
    const url = `${context.origin}/${buildQueryString([
      ["f_search", fSearch],
      ["f_cats", fCats],
      ["next", cursor],
    ])}`;
    return fetchGalleryListPage(context, url);
  },
};

export const profileService = {
  async byId(request: EntityRequestV1, context: PluginInvocationContextV1): Promise<ProfileV1> {
    const host = extractHostFromOrigin(context.origin);
    const id = request.key.id;

    if (context.scope === "account" && context.accountId && id === context.accountId) {
      const credSnap = await readAccountCredential(context);
      const username = credSnap?.credential.username || `User #${id}`;
      return {
        key: { id, host },
        handle: username,
        displayName: username,
        ...(credSnap?.credential.avatarUrl ? { avatarUrl: credSnap.credential.avatarUrl } : {}),
        url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(id)}`,
      };
    }

    const uploaderName = id.startsWith("uploader:") ? id.slice("uploader:".length) : id;
    if (!uploaderName.trim()) {
      throw flare.error({ code: "NotFound", message: { value: "Uploader not found" } });
    }
    return {
      key: { id: `uploader:${uploaderName}`, host },
      handle: uploaderName,
      displayName: uploaderName,
      url: `${context.origin}/uploader/${encodeURIComponent(uploaderName)}`,
    };
  },

  async byHandle(request: HandleRequestV1, context: PluginInvocationContextV1): Promise<ProfileV1> {
    const host = extractHostFromOrigin(context.origin);
    const handle = (request.handle || "").trim();
    if (!handle) {
      throw flare.error({ code: "NotFound", message: { value: "Uploader not found" } });
    }

    if (context.scope === "account" && context.accountId) {
      const credSnap = await readAccountCredential(context);
      const selfName = credSnap?.credential.username;
      if (selfName && selfName.toLowerCase() === handle.toLowerCase()) {
        return {
          key: { id: context.accountId, host },
          handle: selfName,
          displayName: selfName,
          ...(credSnap?.credential.avatarUrl ? { avatarUrl: credSnap.credential.avatarUrl } : {}),
          url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(context.accountId)}`,
        };
      }
    }

    return {
      key: { id: `uploader:${handle}`, host },
      handle,
      displayName: handle,
      url: `${context.origin}/uploader/${encodeURIComponent(handle)}`,
    };
  },

  async timeline(
    request: ProfileTimelineRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<PageV1<TimelineItemV1>> {
    const tabId = request.tabId || "uploads";
    const cursor = request.page?.direction === "older" ? request.page.cursor : undefined;

    if (tabId === "favorites") {
      if (context.scope !== "account") {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
        });
      }
      const url = `${context.origin}/favorites.php${buildQueryString([["next", cursor]])}`;
      return fetchGalleryListPage(context, url);
    }

    if (tabId === "watched") {
      if (context.scope !== "account") {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
        });
      }
      const url = `${context.origin}/watched${buildQueryString([["next", cursor]])}`;
      return fetchGalleryListPage(context, url);
    }

    // uploads tab
    let uploaderName: string | null = null;
    if (request.profile.id.startsWith("uploader:")) {
      uploaderName = request.profile.id.slice("uploader:".length);
    } else if (context.scope === "account" && request.profile.id === context.accountId) {
      const credSnap = await readAccountCredential(context);
      uploaderName = credSnap?.credential.username || null;
    } else {
      uploaderName = request.profile.id;
    }

    if (!uploaderName || uploaderName.startsWith("User #")) {
      return { items: [], endReached: true };
    }
    const url = `${context.origin}/${buildQueryString([
      ["f_search", formatUploaderQuery(uploaderName)],
      ["next", cursor],
    ])}`;
    return fetchGalleryListPage(context, url);
  },
};
