import { readOptions } from "./options";
import {
  EH_ORIGIN,
  EX_ORIGIN,
  EhCredential,
  EhOptions,
  FORUMS_ORIGIN,
} from "./types";

const INVALID_COOKIE_VALUES = new Set(["", "deleted", "expired", "mystery", "0"]);

export function extractHostFromOrigin(origin: string): string {
  const m = /^https:\/\/([^/?#]+)/i.exec(origin.trim());
  return m ? m[1].toLowerCase() : "";
}

export function isExHentaiHost(url: string): boolean {
  const m = /^https:\/\/([^/?#:]+)(?::\d+)?(?:[/?#]|$)/i.exec(url.trim());
  if (!m) return false;
  const host = m[1].toLowerCase();
  return host === "exhentai.org" || host.endsWith(".exhentai.org");
}

const COOKIE_VALUE_RE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x7e]{1,8192}$/;

export function isValidCookieValue(name: string, value: string | undefined | null): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || !COOKIE_VALUE_RE.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower === "deleted" || lower === "expired") return false;
  if (name === "igneous" && lower === "mystery") return false;
  if (name === "ipb_member_id" && (trimmed === "0" || !/^\d+$/.test(trimmed))) return false;
  return true;
}

export function parseSetCookieHeaders(lines: readonly string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!lines || !lines.length) return out;
  for (const line of lines) {
    if (typeof line !== "string") continue;
    const semi = line.indexOf(";");
    const pair = (semi >= 0 ? line.slice(0, semi) : line).trim();
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim().toLowerCase();
    const value = pair.slice(eq + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

export function buildRequestCookies(
  targetUrl: string,
  credential: EhCredential | null,
  options: EhOptions,
  opts?: { omitIgneous?: boolean; guestForceExtended?: boolean },
): { name: string; value: string }[] {
  const cookies: { name: string; value: string }[] = [];
  const isEx = isExHentaiHost(targetUrl);

  if (credential) {
    if (isValidCookieValue("ipb_member_id", credential.memberId)) {
      cookies.push({ name: "ipb_member_id", value: credential.memberId });
    }
    if (isValidCookieValue("ipb_pass_hash", credential.passHash)) {
      cookies.push({ name: "ipb_pass_hash", value: credential.passHash });
    }
    if (isEx && !opts?.omitIgneous && isValidCookieValue("igneous", credential.igneous)) {
      cookies.push({ name: "igneous", value: credential.igneous });
    }
    if (isValidCookieValue("sk", credential.sk)) {
      cookies.push({ name: "sk", value: credential.sk });
    }
    if (isValidCookieValue("hath_perks", credential.hathPerks)) {
      cookies.push({ name: "hath_perks", value: credential.hathPerks });
    }
    if (isValidCookieValue("cf_clearance", credential.cfClearance)) {
      cookies.push({ name: "cf_clearance", value: credential.cfClearance });
    }
  } else if (opts?.guestForceExtended) {
    // Session-less display mode for unauthenticated guest requests only (zero account side effects).
    cookies.push({ name: "sl", value: "dm_2" });
  }

  if (options.bypassContentWarning) {
    cookies.push({ name: "nw", value: "1" });
  }
  return cookies;
}

export function buildMediaCustomHeaders(
  mediaUrl: string,
  origin: string,
  credential: EhCredential | null,
  options: EhOptions,
): Record<string, string> | undefined {
  if (!credential || !isExHentaiHost(mediaUrl)) {
    return undefined;
  }
  const cookies = buildRequestCookies(mediaUrl, credential, options);
  if (!cookies.length) return undefined;
  const headers: Record<string, string> = {
    Cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    Referer: `${origin}/`,
  };
  if (credential.userAgent && credential.userAgent.trim()) {
    headers["User-Agent"] = credential.userAgent.trim();
  }
  return headers;
}

function getHeader(headers: Record<string, string[]> | undefined, name: string): string {
  if (!headers) return "";
  const values = headers[name.toLowerCase()];
  if (!values || !values.length) return "";
  return values.join(", ");
}

export function isCloudflareChallenge(response: HttpResponseV1): boolean {
  const cfMitigated = getHeader(response.headers, "cf-mitigated").toLowerCase();
  if (cfMitigated.includes("challenge")) return true;
  if (response.status === 403 || response.status === 503) {
    const body = response.body || "";
    if (
      body.includes("/cdn-cgi/challenge-platform") ||
      body.includes("cf-browser-verification") ||
      body.includes("Just a moment...")
    ) {
      return true;
    }
  }
  return false;
}

export function isSadPandaHeadResponse(response: HttpResponseV1): boolean {
  const ct = getHeader(response.headers, "content-type").toLowerCase();
  if (ct.startsWith("image/")) return true;
  const cl = getHeader(response.headers, "content-length").trim();
  if (cl === "0" && response.status === 200) return true;
  const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
  if (setCookies.igneous && setCookies.igneous.toLowerCase() === "mystery") return true;
  return false;
}

export function classifyKnownPlainTextError(response: HttpResponseV1): void {
  const body = (response.body || "").trim();
  if (!body || body.length > 2048) return;
  if (/your ip address has been temporarily banned/i.test(body) || /excessive pageloads/i.test(body)) {
    throw flare.error({
      code: "RateLimited",
      message: { value: body },
    });
  }
  if (
    /key missing,\s*or incorrect key provided/i.test(body) ||
    /^gallery not available\.?$/i.test(body) ||
    /this gallery has been removed or is unavailable/i.test(body)
  ) {
    throw flare.error({
      code: "NotFound",
      message: { key: "error.galleryNotFound", fallback: "画廊不存在或已被移除" },
    });
  }
}

export function isSadPandaResponse(targetUrl: string, response: HttpResponseV1, allowNonHtml?: boolean): boolean {
  if (!isExHentaiHost(targetUrl)) return false;
  const ct = getHeader(response.headers, "content-type").toLowerCase();
  if (ct.startsWith("image/")) return true;
  if (allowNonHtml) return false;
  if (response.status !== 200) return false;
  const body = (response.body || "").trim();
  if (!body) return true;
  if (
    body.length < 256 &&
    !body.includes("<html") &&
    !body.includes("<div") &&
    !body.includes("<table") &&
    !body.includes("<script")
  ) {
    if (ct.startsWith("text/plain")) return false;
    return true;
  }
  const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
  if (setCookies.igneous && setCookies.igneous.toLowerCase() === "mystery" && !body.includes('id="nb"')) {
    return true;
  }
  return false;
}

export async function readAccountCredential(
  context: PluginInvocationContextV1,
): Promise<{ credential: EhCredential; revision: string } | null> {
  if (context.scope !== "account" || !context.credentialAvailable) return null;
  try {
    const snap = await flare.credential.read({ withRevision: true });
    const raw = snap.value as unknown as EhCredential | null;
    if (!raw || typeof raw !== "object" || typeof raw.memberId !== "string" || typeof raw.passHash !== "string") {
      return null;
    }
    return { credential: raw, revision: snap.revision };
  } catch {
    return null;
  }
}

export async function updateCredentialFieldsCas(
  patch: Partial<EhCredential>,
): Promise<EhCredential | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const snap = await flare.credential.read({ withRevision: true });
    const current = snap.value as unknown as EhCredential | null;
    if (!current || typeof current !== "object") return null;
    let changed = false;
    const next: EhCredential = { ...current };
    for (const [k, v] of Object.entries(patch) as [keyof EhCredential, string | undefined][]) {
      if (v !== undefined && next[k] !== v) {
        next[k] = v;
        changed = true;
      }
    }
    if (!changed) return current;
    const replaced = await flare.credential.replace(next as unknown as JsonValue, {
      expectedRevision: snap.revision,
    });
    if (replaced) return next;
  }
  return null;
}

async function persistRotatedCookies(
  context: PluginInvocationContextV1,
  response: HttpResponseV1,
  current: EhCredential | null,
): Promise<EhCredential | null> {
  if (!current || context.scope !== "account" || !context.credentialAvailable) return current;
  const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
  const patch: Partial<EhCredential> = {};
  if (isValidCookieValue("igneous", setCookies.igneous) && setCookies.igneous !== current.igneous) {
    patch.igneous = setCookies.igneous;
  }
  if (isValidCookieValue("sk", setCookies.sk) && setCookies.sk !== current.sk) {
    patch.sk = setCookies.sk;
  }
  if (isValidCookieValue("hath_perks", setCookies.hath_perks) && setCookies.hath_perks !== current.hathPerks) {
    patch.hathPerks = setCookies.hath_perks;
  }
  if (!Object.keys(patch).length) return current;
  try {
    const updated = await updateCredentialFieldsCas(patch);
    return updated ?? current;
  } catch {
    return current;
  }
}

export async function probeExHentaiIgneous(
  credential: Pick<EhCredential, "memberId" | "passHash" | "sk" | "hathPerks" | "cfClearance" | "userAgent">,
  omitIgneous = true,
  existingIgneous?: string,
): Promise<{
  ok: boolean;
  igneous: string | null;
  sk: string | null;
  hathPerks: string | null;
  isSadPanda: boolean;
  isMystery: boolean;
  isCloudflare: boolean;
}> {
  const cookies: { name: string; value: string }[] = [
    { name: "ipb_member_id", value: credential.memberId },
    { name: "ipb_pass_hash", value: credential.passHash },
  ];
  if (!omitIgneous && isValidCookieValue("igneous", existingIgneous)) {
    cookies.push({ name: "igneous", value: existingIgneous });
  }
  if (isValidCookieValue("sk", credential.sk)) {
    cookies.push({ name: "sk", value: credential.sk });
  }
  if (isValidCookieValue("hath_perks", credential.hathPerks)) {
    cookies.push({ name: "hath_perks", value: credential.hathPerks });
  }
  if (isValidCookieValue("cf_clearance", credential.cfClearance)) {
    cookies.push({ name: "cf_clearance", value: credential.cfClearance });
  }
  const headers: Record<string, string> = {};
  if (credential.userAgent && credential.userAgent.trim()) {
    headers["User-Agent"] = credential.userAgent.trim();
  }

  const res = await flare.http.request({
    method: "HEAD",
    url: `${EX_ORIGIN}/`,
    redirect: "manual",
    cookies,
    headers: Object.keys(headers).length ? headers : undefined,
  });

  if (isCloudflareChallenge(res)) {
    return { ok: false, igneous: null, sk: null, hathPerks: null, isSadPanda: false, isMystery: false, isCloudflare: true };
  }

  const setCookies = parseSetCookieHeaders(res.headers["set-cookie"]);
  const rawIgneous = setCookies.igneous;
  const isMystery = typeof rawIgneous === "string" && rawIgneous.toLowerCase() === "mystery";
  const validIgneous = isValidCookieValue("igneous", rawIgneous) ? rawIgneous : null;
  const validSk = isValidCookieValue("sk", setCookies.sk) ? setCookies.sk : null;
  const validPerks = isValidCookieValue("hath_perks", setCookies.hath_perks) ? setCookies.hath_perks : null;
  const sadPanda = isSadPandaHeadResponse(res);

  return {
    ok: !sadPanda && !isMystery && (Boolean(validIgneous) || (!omitIgneous && Boolean(existingIgneous))),
    igneous: validIgneous,
    sk: validSk,
    hathPerks: validPerks,
    isSadPanda: sadPanda,
    isMystery,
    isCloudflare: false,
  };
}

function isHostUnavailable(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: string }).code === "host.unavailable");
}

function throwSadPandaAuthError(): never {
  throw flare.error({
    code: "AuthenticationRequired",
    message: {
      key: "error.sadPanda",
      fallback: "ExHentai 会话已失效（Sad Panda），请重新登录或导入有效 igneous",
    },
  });
}

function throwCloudflareError(context: PluginInvocationContextV1): never {
  if (context.scope === "account") {
    throw flare.error({
      code: "ChallengeRequired",
      message: {
        key: "error.cloudflare",
        fallback: "需要完成 Cloudflare 验证以继续访问",
      },
      challenge: {
        url: `${context.origin}/`,
      },
    });
  }
  throw flare.error({
    code: "RateLimited",
    message: {
      key: "error.cloudflareGuest",
      fallback: "游客访问触发了 Cloudflare 验证，请稍后重试或登录账号",
    },
  });
}

export interface EhRequestOptions {
  url: string;
  method?: "GET" | "POST" | "HEAD";
  body?: HttpBodyV1;
  headers?: Record<string, string>;
  redirect?: "follow" | "manual";
  isWrite?: boolean;
  allowNonHtml?: boolean;
  guestForceExtended?: boolean;
  extraCookies?: { name: string; value: string }[];
}

export async function ehRequest(
  context: PluginInvocationContextV1,
  req: EhRequestOptions,
): Promise<{ response: HttpResponseV1; credential: EhCredential | null; options: EhOptions }> {
  const options = await readOptions();
  const credSnap = await readAccountCredential(context);
  let credential = credSnap ? credSnap.credential : null;

  const executeOnce = async (activeCred: EhCredential | null): Promise<HttpResponseV1> => {
    const baseCookies = buildRequestCookies(req.url, activeCred, options, {
      guestForceExtended: req.guestForceExtended,
    });
    const cookies = req.extraCookies ? [...baseCookies, ...req.extraCookies] : baseCookies;
    const headers: Record<string, string> = { ...(req.headers || {}) };
    if (activeCred?.userAgent && activeCred.userAgent.trim() && !headers["User-Agent"]) {
      headers["User-Agent"] = activeCred.userAgent.trim();
    }
    return flare.http.request({
      method: req.method || "GET",
      url: req.url,
      headers: Object.keys(headers).length ? headers : undefined,
      cookies: cookies.length ? cookies : undefined,
      body: req.body,
      redirect: req.redirect,
    });
  };

  const trySilentIgneousRefresh = async (): Promise<EhCredential | null> => {
    if (!credential || context.scope !== "account" || !isExHentaiHost(req.url)) return null;
    let probe;
    try {
      probe = await probeExHentaiIgneous(credential, true);
    } catch {
      return null;
    }
    if (probe.isCloudflare) throwCloudflareError(context);
    if (probe.ok && probe.igneous) {
      const patch: Partial<EhCredential> = { igneous: probe.igneous };
      if (probe.sk) patch.sk = probe.sk;
      if (probe.hathPerks) patch.hathPerks = probe.hathPerks;
      const updated = await updateCredentialFieldsCas(patch);
      return updated ?? { ...credential, ...patch };
    }
    return null;
  };

  let response: HttpResponseV1;
  try {
    response = await executeOnce(credential);
  } catch (err) {
    if (isHostUnavailable(err) && isExHentaiHost(req.url) && credential && context.scope === "account") {
      // Binary Sad Panda image body triggers non-UTF-8 host.unavailable on GET; confirm via HEAD.
      let headConfirm;
      try {
        headConfirm = await probeExHentaiIgneous(credential, false, credential.igneous);
      } catch {
        throw flare.error({
          code: "Network",
          message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
        });
      }
      if (headConfirm.isCloudflare) throwCloudflareError(context);
      if (headConfirm.isSadPanda || headConfirm.isMystery) {
        if (req.isWrite) throwSadPandaAuthError();
        const refreshed = await trySilentIgneousRefresh();
        if (!refreshed) throwSadPandaAuthError();
        credential = refreshed;
        try {
          response = await executeOnce(credential);
        } catch {
          throwSadPandaAuthError();
        }
      } else {
        throw flare.error({
          code: "Network",
          message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
        });
      }
    } else if (isHostUnavailable(err)) {
      throw flare.error({
        code: "Network",
        message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
      });
    } else {
      throw err;
    }
  }

  if (isCloudflareChallenge(response)) {
    throwCloudflareError(context);
  }

  if (response.status === 404) {
    throw flare.error({
      code: "NotFound",
      message: { key: "error.galleryNotFound", fallback: "画廊不存在或已被移除" },
    });
  }
  if (response.status === 429) {
    throw flare.error({
      code: "RateLimited",
      message: { key: "error.rateLimited", fallback: "请求过于频繁，请稍后再试" },
    });
  }

  classifyKnownPlainTextError(response);

  if (isSadPandaResponse(req.url, response, req.allowNonHtml)) {
    if (req.isWrite || !credential || context.scope !== "account") {
      throwSadPandaAuthError();
    }
    const refreshed = await trySilentIgneousRefresh();
    if (!refreshed) throwSadPandaAuthError();
    credential = refreshed;
    try {
      response = await executeOnce(credential);
    } catch {
      throwSadPandaAuthError();
    }
    if (isCloudflareChallenge(response)) throwCloudflareError(context);
    classifyKnownPlainTextError(response);
    if (isSadPandaResponse(req.url, response, req.allowNonHtml)) {
      throwSadPandaAuthError();
    }
  }

  credential = await persistRotatedCookies(context, response, credential);

  if (response.status >= 500) {
    throw flare.error({
      code: "Remote",
      message: { value: `HTTP ${response.status}` },
      remoteCode: String(response.status),
    });
  }
  if (req.redirect !== "manual" && response.status >= 400) {
    throw flare.error({
      code: "Remote",
      message: { value: `HTTP ${response.status}` },
      remoteCode: String(response.status),
    });
  }

  return { response, credential, options };
}

export function isInvalidCookieMarker(val: string | undefined | null): boolean {
  if (!val) return true;
  return INVALID_COOKIE_VALUES.has(val.trim().toLowerCase());
}

export { EH_ORIGIN, EX_ORIGIN, FORUMS_ORIGIN };
