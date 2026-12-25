import { ACCEPT_LANGUAGE, PluginOptions, USER_AGENT } from "./options";

const MAX_REDIRECT_HOPS = 5;

export interface HtmlFetchResult {
  html: string;
  url: string;
  origin: string;
}

export function originOfUrl(url: string): string {
  const match = /^(https:\/\/[^/?#]+)/i.exec(url);
  return match ? match[1].toLowerCase() : "";
}

export function hostOfOrigin(origin: string): string {
  return origin.replace(/^https:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
}

function parseRetryAfter(headers: Record<string, string[]>): number | undefined {
  const raw = headers["retry-after"]?.[0];
  if (!raw) return undefined;
  const seconds = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds, 604800);
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export async function fetchManhuaguiHtml(
  url: string,
  context: PluginInvocationContextV1,
  options: PluginOptions,
  referer?: string,
): Promise<HtmlFetchResult> {
  let currentUrl = url;
  const cookies = options.showR18 ? [{ name: "isAdult", value: "1" }] : undefined;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    let response: HttpResponseV1;
    try {
      response = await flare.http.request({
        method: "GET",
        url: currentUrl,
        headers: {
          "User-Agent": USER_AGENT,
          "Accept-Language": ACCEPT_LANGUAGE,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          Referer: referer ?? `${context.origin}/`,
        },
        cookies,
        redirect: "manual",
      });
    } catch (error) {
      const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
      if (code === "host.unavailable") {
        throw flare.error({
          code: "Network",
          message: {
            key: "error.network",
            fallback: "无法连接到漫画柜，请检查网络或代理设置",
          },
        });
      }
      throw error;
    }

    if (isRedirectStatus(response.status)) {
      if (hop === MAX_REDIRECT_HOPS || !response.redirectUrl) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.blocked",
            fallback: "访问被漫画柜拒绝或触发验证（HTTP {status}），请检查网络/代理",
            args: { status: response.status },
          },
          remoteCode: String(response.status),
        });
      }
      currentUrl = response.redirectUrl;
      continue;
    }

    if (response.status === 404) {
      throw flare.error({
        code: "NotFound",
        message: {
          key: "error.notFound",
          fallback: "未找到对应的漫画或章节",
        },
        remoteCode: "404",
      });
    }

    if (response.status === 429) {
      throw flare.error({
        code: "RateLimited",
        message: {
          key: "error.rateLimited",
          fallback: "请求过于频繁，请稍后再试",
        },
        retryAfterSeconds: parseRetryAfter(response.headers) ?? 15,
        remoteCode: "429",
      });
    }

    if (response.status === 403 || response.status === 503) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.blocked",
          fallback: "访问被漫画柜拒绝或触发验证（HTTP {status}），请检查网络/代理",
          args: { status: response.status },
        },
        remoteCode: String(response.status),
      });
    }

    if (response.status < 200 || response.status >= 300) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.blocked",
          fallback: "访问被漫画柜拒绝或触发验证（HTTP {status}），请检查网络/代理",
          args: { status: response.status },
        },
        remoteCode: String(response.status),
      });
    }

    const finalUrl = response.url || currentUrl;
    const finalOrigin = originOfUrl(finalUrl) || context.origin;
    return {
      html: response.body,
      url: finalUrl,
      origin: finalOrigin,
    };
  }

  throw flare.error({
    code: "Remote",
    message: {
      key: "error.invalidResponse",
      fallback: "漫画柜返回了无法解析的页面内容",
    },
  });
}
