"use strict";
(() => {
  // src/types.ts
  var EH_ORIGIN = "https://e-hentai.org";
  var EX_ORIGIN = "https://exhentai.org";
  var FORUMS_ORIGIN = "https://forums.e-hentai.org";
  var API_ORIGIN = "https://api.e-hentai.org";
  var NS_OPTIONS = "options";
  var NS_GALLERY = "cache_gallery";
  var NS_NL = "cache_nl";
  var NS_FAVNAMES = "cache_favnames";
  var EH_CATEGORIES = [
    { id: "doujinshi", name: "Doujinshi", bit: 2, labelKey: "cat.doujinshi" },
    { id: "manga", name: "Manga", bit: 4, labelKey: "cat.manga" },
    { id: "artistcg", name: "Artist CG", bit: 8, labelKey: "cat.artistcg" },
    { id: "gamecg", name: "Game CG", bit: 16, labelKey: "cat.gamecg" },
    { id: "western", name: "Western", bit: 512, labelKey: "cat.western" },
    { id: "nonh", name: "Non-H", bit: 256, labelKey: "cat.nonh" },
    { id: "imageset", name: "Image Set", bit: 32, labelKey: "cat.imageset" },
    { id: "cosplay", name: "Cosplay", bit: 64, labelKey: "cat.cosplay" },
    { id: "asianporn", name: "Asian Porn", bit: 128, labelKey: "cat.asianporn" },
    { id: "misc", name: "Misc", bit: 1, labelKey: "cat.misc" }
  ];
  var ALL_CATS_MASK = 1023;
  var FAV_BORDER_HEX_COLORS = [
    "000",
    "f00",
    "fa0",
    "dd0",
    "080",
    "9f4",
    "4bf",
    "00f",
    "508",
    "e8e"
  ];
  var NEGOTIATED_ACCOUNT_CAPABILITIES = {
    "flare.datasource.timeline/v1": ["page"],
    "flare.datasource.tab-catalog/v1": ["page"],
    "flare.datasource.timeline-page/v1": ["load"],
    "flare.datasource.search/v1": ["searchPage"],
    "flare.datasource.profile/v1": ["byId", "byHandle", "timeline"],
    "flare.datasource.manga/v1": ["detail", "pages", "pageImage", "comments"],
    "flare.datasource.post/v1": ["mutate"],
    "flare.datasource.session-challenge/v1": ["complete"],
    "flare.datasource.account-capabilities/v1": ["negotiate"]
  };

  // src/options.ts
  var DEFAULT_OPTIONS = {
    excludedCats: 0,
    defaultFavSlot: 0,
    preferJapaneseTitle: true,
    bypassContentWarning: true,
    defaultToplistPeriod: "15",
    readingDirection: "rtl",
    loadOriginal: false,
    useMpv: false
  };
  function clampInt(raw, min, max, fallback) {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (!Number.isFinite(n)) return fallback;
    const rounded = Math.trunc(n);
    if (rounded < min) return min;
    if (rounded > max) return max;
    return rounded;
  }
  function asBool(raw, fallback) {
    if (typeof raw === "boolean") return raw;
    return fallback;
  }
  function asToplistPeriod(raw) {
    if (raw === "11" || raw === "12" || raw === "13" || raw === "15") return raw;
    return DEFAULT_OPTIONS.defaultToplistPeriod;
  }
  function asReadingDirection(raw) {
    if (raw === "rtl" || raw === "ltr" || raw === "webtoon") return raw;
    return DEFAULT_OPTIONS.readingDirection;
  }
  function normalizeOptions(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      excludedCats: clampInt(src.excludedCats, 0, ALL_CATS_MASK, DEFAULT_OPTIONS.excludedCats),
      defaultFavSlot: clampInt(src.defaultFavSlot, 0, 9, DEFAULT_OPTIONS.defaultFavSlot),
      preferJapaneseTitle: asBool(src.preferJapaneseTitle, DEFAULT_OPTIONS.preferJapaneseTitle),
      bypassContentWarning: asBool(src.bypassContentWarning, DEFAULT_OPTIONS.bypassContentWarning),
      defaultToplistPeriod: asToplistPeriod(src.defaultToplistPeriod),
      readingDirection: asReadingDirection(src.readingDirection),
      loadOriginal: asBool(src.loadOriginal, DEFAULT_OPTIONS.loadOriginal),
      useMpv: asBool(src.useMpv, DEFAULT_OPTIONS.useMpv)
    };
  }
  async function readOptions() {
    try {
      const snap = await flare.storage.open(NS_OPTIONS).read();
      return normalizeOptions(snap.values);
    } catch {
      return { ...DEFAULT_OPTIONS };
    }
  }
  async function readCachedFavNames(accountKey) {
    try {
      const snap = await flare.storage.open(NS_FAVNAMES).read([accountKey]);
      const entry = snap.values[accountKey];
      if (entry && Array.isArray(entry.names) && entry.names.length === 10) {
        return entry.names.map((v, i) => typeof v === "string" && v.trim() ? v.trim() : `Favorites ${i}`);
      }
    } catch {
    }
    return null;
  }
  async function writeCachedFavNames(accountKey, names) {
    if (names.length !== 10) return;
    const normalized = names.map((v, i) => typeof v === "string" && v.trim() ? v.trim() : `Favorites ${i}`);
    try {
      const store = flare.storage.open(NS_FAVNAMES);
      const snap = await store.read();
      const entry = { names: normalized, updatedAt: Date.now() };
      await store.write(
        { set: { [accountKey]: entry } },
        { expectedRevision: snap.revision }
      );
    } catch {
    }
  }

  // src/http.ts
  function extractHostFromOrigin(origin) {
    const m = /^https:\/\/([^/?#]+)/i.exec(origin.trim());
    return m ? m[1].toLowerCase() : "";
  }
  function isExHentaiHost(url) {
    const m = /^https:\/\/([^/?#:]+)(?::\d+)?(?:[/?#]|$)/i.exec(url.trim());
    if (!m) return false;
    const host = m[1].toLowerCase();
    return host === "exhentai.org" || host.endsWith(".exhentai.org");
  }
  var COOKIE_VALUE_RE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x7e]{1,8192}$/;
  function isValidCookieValue(name, value) {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed || !COOKIE_VALUE_RE.test(trimmed)) return false;
    const lower = trimmed.toLowerCase();
    if (lower === "deleted" || lower === "expired") return false;
    if (name === "igneous" && lower === "mystery") return false;
    if (name === "ipb_member_id" && (trimmed === "0" || !/^\d+$/.test(trimmed))) return false;
    return true;
  }
  function parseSetCookieHeaders(lines) {
    const out = {};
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
  function buildRequestCookies(targetUrl, credential, options, opts) {
    const cookies = [];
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
      cookies.push({ name: "sl", value: "dm_2" });
    }
    if (options.bypassContentWarning) {
      cookies.push({ name: "nw", value: "1" });
    }
    return cookies;
  }
  function buildMediaCustomHeaders(mediaUrl, origin, credential, options) {
    if (!credential || !isExHentaiHost(mediaUrl)) {
      return void 0;
    }
    const cookies = buildRequestCookies(mediaUrl, credential, options);
    if (!cookies.length) return void 0;
    const headers = {
      Cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
      Referer: `${origin}/`
    };
    if (credential.userAgent && credential.userAgent.trim()) {
      headers["User-Agent"] = credential.userAgent.trim();
    }
    return headers;
  }
  function getHeader(headers, name) {
    if (!headers) return "";
    const values = headers[name.toLowerCase()];
    if (!values || !values.length) return "";
    return values.join(", ");
  }
  function isCloudflareChallenge(response) {
    const cfMitigated = getHeader(response.headers, "cf-mitigated").toLowerCase();
    if (cfMitigated.includes("challenge")) return true;
    if (response.status === 403 || response.status === 503) {
      const body = response.body || "";
      if (body.includes("/cdn-cgi/challenge-platform") || body.includes("cf-browser-verification") || body.includes("Just a moment...")) {
        return true;
      }
    }
    return false;
  }
  function isSadPandaHeadResponse(response) {
    const ct = getHeader(response.headers, "content-type").toLowerCase();
    if (ct.startsWith("image/")) return true;
    const cl = getHeader(response.headers, "content-length").trim();
    if (cl === "0" && response.status === 200) return true;
    const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
    if (setCookies.igneous && setCookies.igneous.toLowerCase() === "mystery") return true;
    return false;
  }
  function classifyKnownPlainTextError(response) {
    const body = (response.body || "").trim();
    if (!body || body.length > 2048) return;
    if (/your ip address has been temporarily banned/i.test(body) || /excessive pageloads/i.test(body)) {
      throw flare.error({
        code: "RateLimited",
        message: { value: body }
      });
    }
    if (/key missing,\s*or incorrect key provided/i.test(body) || /^gallery not available\.?$/i.test(body) || /this gallery has been removed or is unavailable/i.test(body)) {
      throw flare.error({
        code: "NotFound",
        message: { key: "error.galleryNotFound", fallback: "\u753B\u5ECA\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u9664" }
      });
    }
  }
  function isSadPandaResponse(targetUrl, response, allowNonHtml) {
    if (!isExHentaiHost(targetUrl)) return false;
    const ct = getHeader(response.headers, "content-type").toLowerCase();
    if (ct.startsWith("image/")) return true;
    if (allowNonHtml) return false;
    if (response.status !== 200) return false;
    const body = (response.body || "").trim();
    if (!body) return true;
    if (body.length < 256 && !body.includes("<html") && !body.includes("<div") && !body.includes("<table") && !body.includes("<script")) {
      if (ct.startsWith("text/plain")) return false;
      return true;
    }
    const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
    if (setCookies.igneous && setCookies.igneous.toLowerCase() === "mystery" && !body.includes('id="nb"')) {
      return true;
    }
    return false;
  }
  async function readAccountCredential(context) {
    if (context.scope !== "account" || !context.credentialAvailable) return null;
    try {
      const snap = await flare.credential.read({ withRevision: true });
      const raw = snap.value;
      if (!raw || typeof raw !== "object" || typeof raw.memberId !== "string" || typeof raw.passHash !== "string") {
        return null;
      }
      return { credential: raw, revision: snap.revision };
    } catch {
      return null;
    }
  }
  async function updateCredentialFieldsCas(patch) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const snap = await flare.credential.read({ withRevision: true });
      const current = snap.value;
      if (!current || typeof current !== "object") return null;
      let changed = false;
      const next = { ...current };
      for (const [k, v] of Object.entries(patch)) {
        if (v !== void 0 && next[k] !== v) {
          next[k] = v;
          changed = true;
        }
      }
      if (!changed) return current;
      const replaced = await flare.credential.replace(next, {
        expectedRevision: snap.revision
      });
      if (replaced) return next;
    }
    return null;
  }
  async function persistRotatedCookies(context, response, current) {
    if (!current || context.scope !== "account" || !context.credentialAvailable) return current;
    const setCookies = parseSetCookieHeaders(response.headers["set-cookie"]);
    const patch = {};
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
  async function probeExHentaiIgneous(credential, omitIgneous = true, existingIgneous) {
    const cookies = [
      { name: "ipb_member_id", value: credential.memberId },
      { name: "ipb_pass_hash", value: credential.passHash }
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
    const headers = {};
    if (credential.userAgent && credential.userAgent.trim()) {
      headers["User-Agent"] = credential.userAgent.trim();
    }
    const res = await flare.http.request({
      method: "HEAD",
      url: `${EX_ORIGIN}/`,
      redirect: "manual",
      cookies,
      headers: Object.keys(headers).length ? headers : void 0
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
      ok: !sadPanda && !isMystery && (Boolean(validIgneous) || !omitIgneous && Boolean(existingIgneous)),
      igneous: validIgneous,
      sk: validSk,
      hathPerks: validPerks,
      isSadPanda: sadPanda,
      isMystery,
      isCloudflare: false
    };
  }
  function isHostUnavailable(err) {
    return Boolean(err && typeof err === "object" && err.code === "host.unavailable");
  }
  function throwSadPandaAuthError() {
    throw flare.error({
      code: "AuthenticationRequired",
      message: {
        key: "error.sadPanda",
        fallback: "ExHentai \u4F1A\u8BDD\u5DF2\u5931\u6548\uFF08Sad Panda\uFF09\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 igneous"
      }
    });
  }
  function throwCloudflareError(context) {
    if (context.scope === "account") {
      throw flare.error({
        code: "ChallengeRequired",
        message: {
          key: "error.cloudflare",
          fallback: "\u9700\u8981\u5B8C\u6210 Cloudflare \u9A8C\u8BC1\u4EE5\u7EE7\u7EED\u8BBF\u95EE"
        },
        challenge: {
          url: `${context.origin}/`
        }
      });
    }
    throw flare.error({
      code: "RateLimited",
      message: {
        key: "error.cloudflareGuest",
        fallback: "\u6E38\u5BA2\u8BBF\u95EE\u89E6\u53D1\u4E86 Cloudflare \u9A8C\u8BC1\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u767B\u5F55\u8D26\u53F7"
      }
    });
  }
  async function ehRequest(context, req) {
    const options = await readOptions();
    const credSnap = await readAccountCredential(context);
    let credential = credSnap ? credSnap.credential : null;
    const executeOnce = async (activeCred) => {
      const baseCookies = buildRequestCookies(req.url, activeCred, options, {
        guestForceExtended: req.guestForceExtended
      });
      const cookies = req.extraCookies ? [...baseCookies, ...req.extraCookies] : baseCookies;
      const headers = { ...req.headers || {} };
      if (activeCred?.userAgent && activeCred.userAgent.trim() && !headers["User-Agent"]) {
        headers["User-Agent"] = activeCred.userAgent.trim();
      }
      return flare.http.request({
        method: req.method || "GET",
        url: req.url,
        headers: Object.keys(headers).length ? headers : void 0,
        cookies: cookies.length ? cookies : void 0,
        body: req.body,
        redirect: req.redirect
      });
    };
    const trySilentIgneousRefresh = async () => {
      if (!credential || context.scope !== "account" || !isExHentaiHost(req.url)) return null;
      let probe;
      try {
        probe = await probeExHentaiIgneous(credential, true);
      } catch {
        return null;
      }
      if (probe.isCloudflare) throwCloudflareError(context);
      if (probe.ok && probe.igneous) {
        const patch = { igneous: probe.igneous };
        if (probe.sk) patch.sk = probe.sk;
        if (probe.hathPerks) patch.hathPerks = probe.hathPerks;
        const updated = await updateCredentialFieldsCas(patch);
        return updated ?? { ...credential, ...patch };
      }
      return null;
    };
    let response;
    try {
      response = await executeOnce(credential);
    } catch (err) {
      if (isHostUnavailable(err) && isExHentaiHost(req.url) && credential && context.scope === "account") {
        let headConfirm;
        try {
          headConfirm = await probeExHentaiIgneous(credential, false, credential.igneous);
        } catch {
          throw flare.error({
            code: "Network",
            message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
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
            message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
          });
        }
      } else if (isHostUnavailable(err)) {
        throw flare.error({
          code: "Network",
          message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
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
        message: { key: "error.galleryNotFound", fallback: "\u753B\u5ECA\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u9664" }
      });
    }
    if (response.status === 429) {
      throw flare.error({
        code: "RateLimited",
        message: { key: "error.rateLimited", fallback: "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5" }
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
        remoteCode: String(response.status)
      });
    }
    if (req.redirect !== "manual" && response.status >= 400) {
      throw flare.error({
        code: "Remote",
        message: { value: `HTTP ${response.status}` },
        remoteCode: String(response.status)
      });
    }
    return { response, credential, options };
  }

  // src/auth.ts
  var FORUMS_LOGIN_URL = `${FORUMS_ORIGIN}/index.php?act=Login`;
  function pickCookie(list, name, preferredSourceUrl) {
    const lower = name.toLowerCase();
    if (preferredSourceUrl) {
      for (const c of list) {
        if (c.sourceUrl === preferredSourceUrl && c.name.toLowerCase() === lower && isValidCookieValue(lower, c.value)) {
          return c.value.trim();
        }
      }
    }
    for (const c of list) {
      if (c.name.toLowerCase() === lower && isValidCookieValue(lower, c.value)) {
        return c.value.trim();
      }
    }
    return void 0;
  }
  function buildHeaders(userAgent) {
    if (userAgent && userAgent.trim()) {
      return { "User-Agent": userAgent.trim() };
    }
    return void 0;
  }
  async function verifyEhentaiCredentials(memberId, passHash, sk, cfClearance, userAgent) {
    const cookies = [
      { name: "ipb_member_id", value: memberId },
      { name: "ipb_pass_hash", value: passHash }
    ];
    if (isValidCookieValue("sk", sk)) cookies.push({ name: "sk", value: sk });
    if (isValidCookieValue("cf_clearance", cfClearance)) cookies.push({ name: "cf_clearance", value: cfClearance });
    let res;
    try {
      res = await flare.http.request({
        method: "GET",
        url: `${EH_ORIGIN}/uconfig.php`,
        redirect: "manual",
        cookies,
        headers: buildHeaders(userAgent)
      });
    } catch {
      throw flare.error({
        code: "Network",
        message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
      });
    }
    if (isCloudflareChallenge(res)) {
      throw flare.error({
        code: "RateLimited",
        message: { key: "error.cloudflare", fallback: "\u9700\u8981\u5B8C\u6210 Cloudflare \u9A8C\u8BC1\u4EE5\u7EE7\u7EED\u8BBF\u95EE" }
      });
    }
    if (res.status !== 200 || !res.body.includes('id="nb"') || res.body.includes("You must be logged in")) {
      throw flare.error({
        code: "AuthenticationRequired",
        message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
      });
    }
    const rotated = parseSetCookieHeaders(res.headers["set-cookie"]);
    return {
      sk: isValidCookieValue("sk", rotated.sk) ? rotated.sk : sk,
      hathPerks: isValidCookieValue("hath_perks", rotated.hath_perks) ? rotated.hath_perks : void 0
    };
  }
  async function fetchForumProfile(memberId, passHash, userAgent) {
    const fallbackName = `User #${memberId}`;
    try {
      const res = await flare.http.request({
        method: "GET",
        url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(memberId)}`,
        cookies: [
          { name: "ipb_member_id", value: memberId },
          { name: "ipb_pass_hash", value: passHash }
        ],
        headers: buildHeaders(userAgent)
      });
      if (res.status !== 200 || !res.body) return { username: fallbackName };
      const extracted = await flare.html.extract({
        html: res.body,
        baseUrl: `${FORUMS_ORIGIN}/`,
        spec: {
          name: { selector: "#profilename, .maintitle, .ipsUserPhotoLink", extract: "text" },
          avatar: { selector: "img.avatar, #profilename img, .photo", extract: "attr", name: "src", absoluteUrl: true }
        }
      });
      const rawName = typeof extracted.name === "string" ? extracted.name.trim() : "";
      const username = rawName && rawName.length <= 120 ? rawName : fallbackName;
      const rawAvatar = typeof extracted.avatar === "string" ? extracted.avatar.trim() : "";
      const avatarUrl = /^https:\/\//i.test(rawAvatar) ? rawAvatar : void 0;
      return { username, avatarUrl };
    } catch {
      return { username: fallbackName };
    }
  }
  async function verifyAndBuildLoginSuccess(context, raw) {
    const memberId = raw.memberId.trim();
    const passHash = raw.passHash.trim();
    if (!isValidCookieValue("ipb_member_id", memberId) || !isValidCookieValue("ipb_pass_hash", passHash)) {
      throw flare.error({
        code: "Validation",
        message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
      });
    }
    const verifiedEh = await verifyEhentaiCredentials(memberId, passHash, raw.sk, raw.cfClearance, raw.userAgent);
    let sk = verifiedEh.sk;
    let hathPerks = raw.hathPerks || verifiedEh.hathPerks;
    let igneous = isValidCookieValue("igneous", raw.igneous) ? raw.igneous : void 0;
    if (context.origin === EX_ORIGIN) {
      if (!igneous) {
        const probe = await probeExHentaiIgneous(
          { memberId, passHash, sk, hathPerks, cfClearance: raw.cfClearance, userAgent: raw.userAgent },
          true
        );
        if (probe.isCloudflare) {
          throw flare.error({
            code: "RateLimited",
            message: { key: "error.cloudflare", fallback: "\u9700\u8981\u5B8C\u6210 Cloudflare \u9A8C\u8BC1\u4EE5\u7EE7\u7EED\u8BBF\u95EE" }
          });
        }
        if (!probe.ok || !probe.igneous) {
          throw flare.error({
            code: "Remote",
            message: {
              key: "error.exAccessDenied",
              fallback: "\u5F53\u524D\u8D26\u53F7\u6216 IP \u6682\u65E0 ExHentai \u8BBF\u95EE\u6743\u9650\uFF08\u6536\u5230 igneous=mystery\uFF09\uFF0C\u53EF\u6539\u7528 Cookie \u5BFC\u5165\u7C98\u8D34\u53EF\u7528 igneous"
            }
          });
        }
        igneous = probe.igneous;
        if (probe.sk) sk = probe.sk;
        if (probe.hathPerks) hathPerks = probe.hathPerks;
      }
      let exCheck;
      try {
        exCheck = await probeExHentaiIgneous(
          { memberId, passHash, sk, hathPerks, cfClearance: raw.cfClearance, userAgent: raw.userAgent },
          false,
          igneous
        );
      } catch {
        throw flare.error({
          code: "Network",
          message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
        });
      }
      if (exCheck.isCloudflare) {
        throw flare.error({
          code: "RateLimited",
          message: { key: "error.cloudflare", fallback: "\u9700\u8981\u5B8C\u6210 Cloudflare \u9A8C\u8BC1\u4EE5\u7EE7\u7EED\u8BBF\u95EE" }
        });
      }
      if (exCheck.isSadPanda || exCheck.isMystery) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.exAccessDenied",
            fallback: "\u5F53\u524D\u8D26\u53F7\u6216 IP \u6682\u65E0 ExHentai \u8BBF\u95EE\u6743\u9650\uFF08\u6536\u5230 igneous=mystery\uFF09\uFF0C\u53EF\u6539\u7528 Cookie \u5BFC\u5165\u7C98\u8D34\u53EF\u7528 igneous"
          }
        });
      }
      if (exCheck.igneous) igneous = exCheck.igneous;
      if (exCheck.sk) sk = exCheck.sk;
      if (exCheck.hathPerks) hathPerks = exCheck.hathPerks;
      let exHtml;
      try {
        exHtml = await flare.http.request({
          method: "GET",
          url: `${EX_ORIGIN}/`,
          cookies: [
            { name: "ipb_member_id", value: memberId },
            { name: "ipb_pass_hash", value: passHash },
            { name: "igneous", value: igneous },
            ...isValidCookieValue("sk", sk) ? [{ name: "sk", value: sk }] : [],
            ...isValidCookieValue("cf_clearance", raw.cfClearance) ? [{ name: "cf_clearance", value: raw.cfClearance }] : []
          ],
          headers: buildHeaders(raw.userAgent)
        });
      } catch {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.exAccessDenied",
            fallback: "\u5F53\u524D\u8D26\u53F7\u6216 IP \u6682\u65E0 ExHentai \u8BBF\u95EE\u6743\u9650\uFF08\u6536\u5230 igneous=mystery\uFF09\uFF0C\u53EF\u6539\u7528 Cookie \u5BFC\u5165\u7C98\u8D34\u53EF\u7528 igneous"
          }
        });
      }
      if (isCloudflareChallenge(exHtml)) {
        throw flare.error({
          code: "RateLimited",
          message: { key: "error.cloudflare", fallback: "\u9700\u8981\u5B8C\u6210 Cloudflare \u9A8C\u8BC1\u4EE5\u7EE7\u7EED\u8BBF\u95EE" }
        });
      }
      if (isSadPandaResponse(`${EX_ORIGIN}/`, exHtml) || !exHtml.body.includes('id="nb"')) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.exAccessDenied",
            fallback: "\u5F53\u524D\u8D26\u53F7\u6216 IP \u6682\u65E0 ExHentai \u8BBF\u95EE\u6743\u9650\uFF08\u6536\u5230 igneous=mystery\uFF09\uFF0C\u53EF\u6539\u7528 Cookie \u5BFC\u5165\u7C98\u8D34\u53EF\u7528 igneous"
          }
        });
      }
    }
    const forum = await fetchForumProfile(memberId, passHash, raw.userAgent);
    const host = extractHostFromOrigin(context.origin);
    const credential = {
      memberId,
      passHash,
      ...igneous ? { igneous } : {},
      ...isValidCookieValue("sk", sk) ? { sk } : {},
      ...isValidCookieValue("hath_perks", hathPerks) ? { hathPerks } : {},
      ...isValidCookieValue("cf_clearance", raw.cfClearance) ? { cfClearance: raw.cfClearance } : {},
      ...raw.userAgent && raw.userAgent.trim() ? { userAgent: raw.userAgent.trim() } : {},
      username: forum.username,
      ...forum.avatarUrl ? { avatarUrl: forum.avatarUrl } : {}
    };
    const profile = {
      key: { id: memberId, host },
      handle: forum.username,
      displayName: forum.username,
      ...forum.avatarUrl ? { avatarUrl: forum.avatarUrl } : {},
      url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(memberId)}`
    };
    return {
      type: "success",
      value: {
        accountId: memberId,
        origin: context.origin,
        credential,
        profile,
        capabilities: NEGOTIATED_ACCOUNT_CAPABILITIES
      }
    };
  }
  var authLoginHandlers = {
    browser: {
      begin() {
        return {
          type: "webCookie",
          startUrl: FORUMS_LOGIN_URL
        };
      },
      async check(request, context) {
        const list = request.cookies?.cookies || [];
        const memberId = pickCookie(list, "ipb_member_id", `${EH_ORIGIN}/`);
        const passHash = pickCookie(list, "ipb_pass_hash", `${EH_ORIGIN}/`);
        if (!isValidCookieValue("ipb_member_id", memberId) || !isValidCookieValue("ipb_pass_hash", passHash)) {
          return { type: "pending" };
        }
        const igneous = pickCookie(list, "igneous", `${context.origin}/`);
        const sk = pickCookie(list, "sk", `${context.origin}/`) || pickCookie(list, "sk", `${EH_ORIGIN}/`);
        const hathPerks = pickCookie(list, "hath_perks", `${EH_ORIGIN}/`);
        const cfClearance = pickCookie(list, "cf_clearance", `${context.origin}/`);
        return verifyAndBuildLoginSuccess(context, {
          memberId,
          passHash,
          igneous,
          sk,
          hathPerks,
          cfClearance,
          userAgent: request.userAgent
        });
      }
    },
    cookie: {
      async begin(request, context) {
        const values = request.values || {};
        return verifyAndBuildLoginSuccess(context, {
          memberId: values.ipb_member_id || "",
          passHash: values.ipb_pass_hash || "",
          igneous: values.igneous || void 0,
          sk: values.sk || void 0
        });
      }
    }
  };
  var sessionChallengeService = {
    async complete(request, context) {
      const list = request.cookies?.cookies || [];
      const cfClearance = pickCookie(list, "cf_clearance", `${context.origin}/`);
      if (!isValidCookieValue("cf_clearance", cfClearance)) {
        return { type: "pending" };
      }
      const credSnap = await readAccountCredential(context);
      if (!credSnap) {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
        });
      }
      const patch = { cfClearance };
      if (request.userAgent && request.userAgent.trim()) {
        patch.userAgent = request.userAgent.trim();
      }
      const merged = await updateCredentialFieldsCas(patch) ?? { ...credSnap.credential, ...patch };
      const cookies = [
        { name: "ipb_member_id", value: merged.memberId },
        { name: "ipb_pass_hash", value: merged.passHash },
        { name: "cf_clearance", value: cfClearance }
      ];
      if (context.origin === EX_ORIGIN && isValidCookieValue("igneous", merged.igneous)) {
        cookies.push({ name: "igneous", value: merged.igneous });
      }
      if (isValidCookieValue("sk", merged.sk)) {
        cookies.push({ name: "sk", value: merged.sk });
      }
      let check;
      try {
        check = await flare.http.request({
          method: "GET",
          url: `${context.origin}/`,
          cookies,
          headers: buildHeaders(merged.userAgent)
        });
      } catch {
        if (context.origin === EX_ORIGIN) {
          throw flare.error({
            code: "AuthenticationRequired",
            message: { key: "error.sadPanda", fallback: "ExHentai \u4F1A\u8BDD\u5DF2\u5931\u6548\uFF08Sad Panda\uFF09\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 igneous" }
          });
        }
        throw flare.error({
          code: "Network",
          message: { key: "error.network", fallback: "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u6216\u4EE3\u7406\u8BBE\u7F6E" }
        });
      }
      if (isCloudflareChallenge(check)) {
        return { type: "pending" };
      }
      if (isSadPandaResponse(`${context.origin}/`, check)) {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.sadPanda", fallback: "ExHentai \u4F1A\u8BDD\u5DF2\u5931\u6548\uFF08Sad Panda\uFF09\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 igneous" }
        });
      }
      return { type: "completed" };
    }
  };
  var accountCapabilitiesService = {
    async negotiate() {
      return { capabilities: NEGOTIATED_ACCOUNT_CAPABILITIES };
    }
  };

  // src/parsers/list.ts
  var DEFAULT_EH_COVER_WIDTH = 250;
  var DEFAULT_EH_COVER_HEIGHT = 354;
  function parsePositiveDim(raw) {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : NaN;
    if (!Number.isFinite(n)) return null;
    const rounded = Math.round(n);
    return rounded >= 1 && rounded <= 1e5 ? rounded : null;
  }
  function parseStyleDim(style, prop) {
    if (!style) return null;
    const re = new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*px`, "i");
    const m = re.exec(style);
    return m ? parsePositiveDim(m[1]) : null;
  }
  function extractDimensions(candidates) {
    for (const c of candidates) {
      const w = parseStyleDim(c.style, "width") ?? parsePositiveDim(c.width);
      const h = parseStyleDim(c.style, "height") ?? parsePositiveDim(c.height);
      if (w !== null && h !== null) {
        return { width: w, height: h };
      }
    }
    return null;
  }
  function parseGalleryUrlIds(url) {
    if (!url) return null;
    const m = /\/g\/(\d+)\/([0-9a-f]+)/i.exec(url);
    if (!m) return null;
    return { gid: m[1], token: m[2].toLowerCase() };
  }
  function normalizeHttpsUrl(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || /^data:/i.test(trimmed) || /^javascript:/i.test(trimmed)) return null;
    if (trimmed.startsWith("//")) return `https:${trimmed}`;
    if (/^https:\/\//i.test(trimmed)) return trimmed;
    if (/^http:\/\//i.test(trimmed)) return `https://${trimmed.slice("http://".length)}`;
    return null;
  }
  function parseRatingFromStyle(style) {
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
  function parseFavoriteSlotFromStyle(style) {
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
  function parseEhDateToIso(raw) {
    if (raw) {
      const m = /(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(raw);
      if (m) {
        return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`;
      }
    }
    return "1970-01-01T00:00:00Z";
  }
  function parsePagesNumber(texts) {
    for (const t of texts) {
      if (!t) continue;
      const m = /(\d+)\s*pages?/i.exec(t);
      if (m) return Number(m[1]);
    }
    return null;
  }
  function extractQueryParam(href, param) {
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
  function extractLanguageFromTags(tags) {
    for (const tag of tags) {
      const m = /^language:(.+)$/i.exec(tag.trim());
      if (m && m[1].toLowerCase() !== "translated" && m[1].toLowerCase() !== "rewrite") {
        return m[1].trim();
      }
    }
    return null;
  }
  function asString(v) {
    return typeof v === "string" ? v.trim() : "";
  }
  function asStringArray(v) {
    if (!Array.isArray(v)) return [];
    return v.filter((item) => typeof item === "string" && item.trim().length > 0).map((s) => s.trim());
  }
  async function parseGalleryListHtml(html, baseUrl, opts) {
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
            href: { selector: "a", extract: "attr", name: "href", absoluteUrl: true }
          }
        }
      }
    });
    const hasNav = Boolean(meta.hasNav);
    const hasAnyItg = Boolean(meta.hasAnyItg);
    const warning = asString(meta.warning) || null;
    if (!hasNav && !hasAnyItg) {
      throw flare.error({
        code: "InvalidResponse",
        message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
      });
    }
    let items = [];
    if (meta.hasGld) {
      items = await parseThumbnailLayout(html, baseUrl);
    } else if (meta.hasGlte) {
      items = await parseExtendedLayout(html, baseUrl);
    } else if (meta.hasGltc) {
      items = await parseCompactLayout(html, baseUrl);
    } else if (meta.hasGltm) {
      items = await parseMinimalLayout(html, baseUrl);
    } else if (hasAnyItg) {
      items = await parseCompactLayout(html, baseUrl);
    }
    let nextCursor = null;
    if (opts?.isToplist) {
      const pttCells = Array.isArray(meta.pttCells) ? meta.pttCells : [];
      const lastCell = pttCells.length ? pttCells[pttCells.length - 1] : null;
      const isDisabled = Boolean(lastCell && typeof lastCell.cls === "string" && lastCell.cls.includes("ptdd"));
      const hasNextArrow = Boolean(
        !isDisabled && pttCells.some((c) => asString(c.text) === ">" && Boolean(c.href))
      );
      const currentPage = opts.currentToplistPage ?? 0;
      if (hasNextArrow && currentPage < 199) {
        nextCursor = String(currentPage + 1);
      }
    } else {
      const candidateHrefs = [
        asString(meta.unextHref),
        asString(meta.dnextHref),
        asString(meta.relNextHref)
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
      warning
    };
  }
  async function parseThumbnailLayout(html, baseUrl) {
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
        tagTitles: { selector: ".gt, .gtl, .gtw", all: true, extract: "attr", name: "title" }
      }
    });
    const out = [];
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
        { style: asString(row.boxStyle) }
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
        tags
      });
    }
    return out;
  }
  async function parseExtendedLayout(html, baseUrl) {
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
            vals: { selector: "div", all: true, extract: "text" }
          }
        }
      }
    });
    const out = [];
    for (const row of rows) {
      if (row.hasHeader || row.isAd) continue;
      const url = asString(row.linkUrl);
      const ids = parseGalleryUrlIds(url);
      if (!ids) continue;
      const tags = [];
      if (Array.isArray(row.tagRows)) {
        for (const tr of row.tagRows) {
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
        { style: asString(row.boxStyle) }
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
        tags
      });
    }
    return out;
  }
  async function parseCompactLayout(html, baseUrl) {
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
        tagTitles: { selector: ".gl3c .gt, .gl3c .gtl, .gl3c .gtw", all: true, extract: "attr", name: "title" }
      }
    });
    const out = [];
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
        { style: asString(row.boxStyle) }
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
        tags
      });
    }
    return out;
  }
  async function parseMinimalLayout(html, baseUrl) {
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
        tagTitles: { selector: ".gt, .gtl, .gtw", all: true, extract: "attr", name: "title" }
      }
    });
    const out = [];
    for (const row of rows) {
      if (row.hasHeader || row.isAd) continue;
      const url = asString(row.linkUrl);
      const ids = parseGalleryUrlIds(url);
      if (!ids) continue;
      const tags = asStringArray(row.tagTitles);
      const dims = extractDimensions([
        { style: asString(row.imgStyle), width: asString(row.imgWidth), height: asString(row.imgHeight) },
        { style: asString(row.boxStyle) }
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
        tags
      });
    }
    return out;
  }
  async function parseFavoriteCategoryNames(html) {
    const rows = await flare.html.query({
      html,
      selector: ".fp:not(.fps)",
      fields: {
        divs: { selector: "div", all: true, extract: "text" }
      }
    });
    if (!rows.length) return null;
    const names = [];
    const counts = [];
    for (let i = 0; i < Math.min(10, rows.length); i += 1) {
      const divs = Array.isArray(rows[i].divs) ? rows[i].divs : [];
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
  function formatGallerySummaryLine(card) {
    const parts = [card.category || "Misc"];
    if (card.pages !== null && card.pages > 0) parts.push(`${card.pages}P`);
    if (card.rating !== null) parts.push(`\u2605${card.rating.toFixed(1)}`);
    if (card.language) parts.push(card.language);
    return parts.join(" \xB7 ");
  }
  function mapGalleryCardToPost(card, context, credential, options) {
    const host = extractHostFromOrigin(context.origin);
    const key = { id: `${card.gid}/${card.token}`, host };
    const summary = formatGallerySummaryLine(card);
    const media = [];
    if (card.coverUrl) {
      const customHeaders = buildMediaCustomHeaders(card.coverUrl, context.origin, credential, options);
      media.push({
        id: `cover-${card.gid}`,
        type: "image",
        url: card.coverUrl,
        width: card.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
        height: card.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
        ...customHeaders ? { customHeaders } : {}
      });
    }
    const author = card.uploader ? {
      key: { id: `uploader:${card.uploader}`, host },
      handle: card.uploader,
      displayName: card.uploader,
      url: `${context.origin}/uploader/${encodeURIComponent(card.uploader)}`
    } : void 0;
    const isBookmarked = card.favoriteSlot !== null;
    const actions = context.scope === "account" ? [
      {
        action: isBookmarked ? "Unbookmark" : "Bookmark",
        active: isBookmarked,
        enabled: true,
        actionToken: `${card.gid}/${card.token}`
      }
    ] : void 0;
    return {
      key,
      ...author ? { author } : {},
      createdAt: card.postedAt,
      content: { format: "plain", value: `${card.title}
${summary}` },
      detailType: "manga",
      showGalleryContent: true,
      url: `${context.origin}/g/${card.gid}/${card.token}/`,
      ...media.length ? { media } : {},
      ...actions ? { actions } : {}
    };
  }

  // src/parsers/detail.ts
  var MONTHS = {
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
    december: "12"
  };
  function asString2(v) {
    return typeof v === "string" ? v.trim() : "";
  }
  function asStringArray2(v) {
    if (!Array.isArray(v)) return [];
    return v.filter((x) => typeof x === "string" && x.trim().length > 0).map((s) => s.trim());
  }
  function isContentWarningPage(html) {
    return html.includes("Content Warning") && (html.includes("Offensive For Everyone") || html.includes("Never Warn Me Again") || html.includes("nw=session"));
  }
  function parseCommentDateToIso(raw) {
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
  function parseSinglePageHref(href) {
    const m = /\/s\/([0-9a-f]+)\/(\d+)-(\d+)/i.exec(href);
    if (!m) return null;
    const pageNum = Number(m[3]);
    if (!Number.isFinite(pageNum) || pageNum < 1) return null;
    return { ptoken: m[1].toLowerCase(), gid: m[2], pageNum };
  }
  function isSpriteThumb(imgSrc, divStyle) {
    if (divStyle && /background\s*:/i.test(divStyle) && /url\(/i.test(divStyle)) {
      return true;
    }
    if (!imgSrc) return true;
    if (/blank\.gif(?:[?#]|$)/i.test(imgSrc)) return true;
    return false;
  }
  async function parseGalleryThumbnailsHtml(html, baseUrl) {
    const rows = await flare.html.query({
      html,
      baseUrl,
      selector: "#gdt a[href*='/s/']",
      fields: {
        href: { extract: "attr", name: "href", absoluteUrl: true },
        imgDataSrc: { selector: "img", extract: "attr", name: "data-src", absoluteUrl: true },
        imgSrc: { selector: "img", extract: "attr", name: "src", absoluteUrl: true },
        divStyle: { selector: "div", extract: "attr", name: "style" }
      }
    });
    const byPage = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const href = asString2(row.href);
      const parsed = parseSinglePageHref(href);
      if (!parsed) continue;
      const rawImg = normalizeHttpsUrl(asString2(row.imgDataSrc)) || normalizeHttpsUrl(asString2(row.imgSrc));
      const divStyle = asString2(row.divStyle);
      const previewUrl = isSpriteThumb(rawImg, divStyle) ? null : rawImg;
      byPage.set(parsed.pageNum, {
        pageNum: parsed.pageNum,
        ptoken: parsed.ptoken,
        previewUrl
      });
    }
    return Array.from(byPage.values()).sort((a, b) => a.pageNum - b.pageNum);
  }
  async function parseGalleryCommentsHtml(html, baseUrl = "https://e-hentai.org/") {
    const meta = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        moreLink: { selector: "#chd a[href*='hc=1']", extract: "exists" }
      }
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
        bodyHtml: { selector: ".c6", extract: "html" }
      }
    });
    const comments = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const bodyHtml = asString2(row.bodyHtml);
      if (!bodyHtml) continue;
      const id = asString2(row.anchorName) || asString2(row.bodyId) || `idx-${i}`;
      const author = asString2(row.author) || "Anonymous";
      const headerText = asString2(row.headerText);
      const uploaderLabel = asString2(row.uploaderLabel);
      const isUploader = /uploader/i.test(uploaderLabel);
      const score = asString2(row.score) || null;
      comments.push({
        id,
        author,
        postedAt: parseCommentDateToIso(headerText),
        score,
        isUploader,
        bodyHtml
      });
    }
    return {
      comments,
      hasMoreComments: Boolean(meta.moreLink)
    };
  }
  async function parseNewerVersionsFromGndHtml(gndHtml) {
    if (!gndHtml) return [];
    const versions = [];
    const re = /<a\b[^>]*href=(?:"([^"]*\/g\/(\d+)\/([0-9a-f]+)\/?[^"]*)"|'([^']*\/g\/(\d+)\/([0-9a-f]+)\/?[^']*)')[^>]*>([\s\S]*?)<\/a>(?:\s*,\s*added\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}))?/gi;
    let m;
    while ((m = re.exec(gndHtml)) !== null) {
      const gid = m[2] || m[5];
      const token = (m[3] || m[6] || "").toLowerCase();
      const rawTitle = m[7].replace(/<[^>]+>/g, "").trim();
      const title = rawTitle ? (await flare.html.decodeEntities(rawTitle)).trim() : `Gallery ${gid}`;
      versions.push({
        gid,
        token,
        title: title || `Gallery ${gid}`,
        postedAt: parseEhDateToIso(m[8] || "")
      });
    }
    return versions;
  }
  function escapeAttrValue(str) {
    return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function sanitizeRichTextUrl(raw, origin) {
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
  function extractAttrFromTagAttrs(attrsText, attrName) {
    const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, "i");
    const m = re.exec(attrsText);
    if (!m) return null;
    return m[1] ?? m[2] ?? m[3] ?? null;
  }
  function sanitizeCommentHtml(html, origin) {
    let out = html.replace(/\r\n?/g, "\n");
    out = out.replace(/<img\b([^>]*?)\/?>/gi, (_whole, attrs) => {
      const rawSrc = extractAttrFromTagAttrs(attrs, "src");
      const safeSrc = sanitizeRichTextUrl(rawSrc, origin);
      if (!safeSrc) return "";
      return `<img src="${escapeAttrValue(safeSrc)}" />`;
    });
    out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_whole, attrs, inner) => {
      const rawHref = extractAttrFromTagAttrs(attrs, "href");
      const safeHref = sanitizeRichTextUrl(rawHref, origin);
      if (!safeHref) return inner;
      return `<a href="${escapeAttrValue(safeHref)}">${inner}</a>`;
    });
    out = out.replace(/<emoji\b([^>]*?)\/?>/gi, (_whole, attrs) => {
      const rawTarget = extractAttrFromTagAttrs(attrs, "target");
      const safeTarget = sanitizeRichTextUrl(rawTarget, origin);
      if (!safeTarget) return "";
      return `<emoji target="${escapeAttrValue(safeTarget)}" />`;
    });
    out = out.replace(/(?:[ \t]*\n[ \t]*)*<br\b[^>]*\/?>(?:[ \t]*\n[ \t]*)*/gi, "<br />");
    out = out.replace(
      /[ \t]*\n[ \t]*(?=<\/?(?:p|div|blockquote|li|ul|ol|h[1-6]|figure|figcaption|center)\b)/gi,
      ""
    );
    out = out.replace(
      /(<\/?(?:p|div|blockquote|li|ul|ol|h[1-6]|figure|figcaption|center)\b[^>]*>)[ \t]*\n[ \t]*/gi,
      "$1"
    );
    out = out.replace(/[ \t]*\n[ \t]*/g, " ");
    out = out.trim().replace(/^(?:<br \/>)+|(?:<br \/>)+$/g, "").trim();
    return out;
  }
  async function parseGalleryDetailHtml(html, gid, token, baseUrl) {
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
            linkHref: { selector: ".gdt2 a", extract: "attr", name: "href", absoluteUrl: true }
          }
        },
        tagRows: {
          selector: "#taglist tr",
          all: true,
          fields: {
            ns: { selector: ".tc", extract: "text" },
            tags: { selector: "td a", all: true, extract: "text" }
          }
        }
      }
    });
    const titleEn = asString2(extracted.titleEn);
    if (!titleEn) {
      throw flare.error({
        code: "InvalidResponse",
        message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
      });
    }
    const titleJp = asString2(extracted.titleJp) || null;
    const coverStyle = asString2(extracted.coverStyle);
    const coverMatch = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i.exec(coverStyle);
    const coverUrl = normalizeHttpsUrl(coverMatch ? coverMatch[1] : null);
    const coverDims = extractDimensions([{ style: coverStyle }]);
    let postedAt = "1970-01-01T00:00:00Z";
    let parentUrl = null;
    let visible = null;
    let language = null;
    let fileSize = null;
    let totalCount = 0;
    let favoritesCount = null;
    if (Array.isArray(extracted.metaRows)) {
      for (const row of extracted.metaRows) {
        const label = asString2(row.label).replace(/:$/, "").toLowerCase();
        const val = asString2(row.value);
        if (!label || !val) continue;
        if (label === "posted") {
          postedAt = parseEhDateToIso(val);
        } else if (label === "parent" && val.toLowerCase() !== "none") {
          parentUrl = normalizeHttpsUrl(asString2(row.linkHref));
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
    const ratingLabel = asString2(extracted.ratingLabel);
    const ratingMatch = /([0-9]+(?:\.[0-9]+)?)/.exec(ratingLabel);
    const rating = ratingMatch ? Number(ratingMatch[1]) : null;
    const ratingCountNum = Number(asString2(extracted.ratingCount));
    const ratingCount = Number.isFinite(ratingCountNum) && ratingCountNum > 0 ? ratingCountNum : null;
    const favText = asString2(extracted.favText);
    const favIconStyle = asString2(extracted.favIconStyle);
    const isFavorited = Boolean(favText && !/^add to favorites$/i.test(favText)) || Boolean(favIconStyle) && !/background-image\s*:\s*none/i.test(favIconStyle) && /background-position/i.test(favIconStyle);
    const favoriteSlotName = isFavorited && favText ? favText : null;
    const tagGroups = [];
    if (Array.isArray(extracted.tagRows)) {
      for (const row of extracted.tagRows) {
        const ns = asString2(row.ns).replace(/:$/, "").toLowerCase() || "misc";
        const tags = asStringArray2(row.tags);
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
    const newerVersions = await parseNewerVersionsFromGndHtml(asString2(extracted.gndHtml));
    return {
      gid,
      token,
      url: baseUrl,
      titleEn,
      titleJp,
      coverUrl,
      coverWidth: coverDims?.width ?? DEFAULT_EH_COVER_WIDTH,
      coverHeight: coverDims?.height ?? DEFAULT_EH_COVER_HEIGHT,
      category: asString2(extracted.category) || "Misc",
      uploader: asString2(extracted.uploader) || null,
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
      hasMoreComments
    };
  }
  function selectPrimaryTitle(detail, options) {
    if (options.preferJapaneseTitle && detail.titleJp) {
      return { primary: detail.titleJp, alt: detail.titleEn !== detail.titleJp ? [detail.titleEn] : [] };
    }
    return {
      primary: detail.titleEn,
      alt: detail.titleJp && detail.titleJp !== detail.titleEn ? [detail.titleJp] : []
    };
  }
  function mapGalleryDetailToManga(detail, context, credential, options) {
    const host = extractHostFromOrigin(context.origin);
    const key = { id: `${detail.gid}/${detail.token}`, host };
    const { primary, alt } = selectPrimaryTitle(detail, options);
    const coverCustomHeaders = detail.coverUrl ? buildMediaCustomHeaders(detail.coverUrl, context.origin, credential, options) : void 0;
    const cover = detail.coverUrl ? {
      id: `cover-${detail.gid}`,
      type: "image",
      url: detail.coverUrl,
      width: detail.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
      height: detail.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
      ...coverCustomHeaders ? { customHeaders: coverCustomHeaders } : {}
    } : void 0;
    const author = detail.uploader ? {
      key: { id: `uploader:${detail.uploader}`, host },
      handle: detail.uploader,
      displayName: detail.uploader,
      url: `${context.origin}/uploader/${encodeURIComponent(detail.uploader)}`
    } : void 0;
    const artists = detail.tagGroups.find((g) => g.namespace === "artist")?.tags ?? [];
    const authors = detail.uploader ? [detail.uploader] : [];
    const infoLines = [
      formatGallerySummaryLine({
        category: detail.category,
        pages: detail.totalCount,
        rating: detail.rating,
        language: detail.language
      })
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
    const tagGroups = detail.tagGroups.map((group) => ({
      id: group.namespace,
      title: { value: group.namespace },
      tags: group.tags.map((tag) => ({
        name: tag,
        target: {
          type: "timelinePage",
          pageId: "tag",
          title: { value: `${group.namespace}:${tag}` },
          parameters: { namespace: group.namespace, tag },
          display: "Grid"
        }
      }))
    }));
    const chapters = [];
    if (detail.newerVersions.length > 0) {
      chapters.push({
        id: `${detail.gid}/${detail.token}`,
        title: `v1: ${primary}`,
        subtitle: `${detail.totalCount} pages`,
        uploadedAt: detail.postedAt,
        url: `${context.origin}/g/${detail.gid}/${detail.token}/`
      });
      for (let i = 0; i < detail.newerVersions.length; i += 1) {
        const ver = detail.newerVersions[i];
        chapters.push({
          id: `${ver.gid}/${ver.token}`,
          title: `v${i + 2}: ${ver.title}`,
          uploadedAt: ver.postedAt,
          url: `${context.origin}/g/${ver.gid}/${ver.token}/`
        });
      }
    } else {
      chapters.push({
        id: `${detail.gid}/${detail.token}`,
        title: primary,
        subtitle: `${detail.totalCount} pages`,
        uploadedAt: detail.postedAt,
        url: `${context.origin}/g/${detail.gid}/${detail.token}/`
      });
    }
    const actions = context.scope === "account" ? [
      {
        action: detail.isFavorited ? "Unbookmark" : "Bookmark",
        active: detail.isFavorited,
        enabled: true,
        ...detail.favoritesCount !== null ? { count: detail.favoritesCount } : {},
        actionToken: `${detail.gid}/${detail.token}`
      }
    ] : void 0;
    return {
      key,
      title: primary,
      ...alt.length ? { altTitles: alt } : {},
      ...cover ? { cover } : {},
      ...author ? { author } : {},
      ...authors.length ? { authors } : {},
      ...artists.length ? { artists } : {},
      status: "completed",
      content: { format: "plain", value: infoLines.join("\n") },
      url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
      updatedAt: detail.postedAt,
      readingDirection: options.readingDirection,
      ...tagGroups.length ? { tagGroups } : {},
      chapters,
      ...actions ? { actions } : {}
    };
  }
  function mapGalleryDetailToPost(detail, context, credential, options) {
    const host = extractHostFromOrigin(context.origin);
    const key = { id: `${detail.gid}/${detail.token}`, host };
    const { primary } = selectPrimaryTitle(detail, options);
    const summary = formatGallerySummaryLine({
      category: detail.category,
      pages: detail.totalCount,
      rating: detail.rating,
      language: detail.language
    });
    const media = [];
    if (detail.coverUrl) {
      const customHeaders = buildMediaCustomHeaders(detail.coverUrl, context.origin, credential, options);
      media.push({
        id: `cover-${detail.gid}`,
        type: "image",
        url: detail.coverUrl,
        width: detail.coverWidth ?? DEFAULT_EH_COVER_WIDTH,
        height: detail.coverHeight ?? DEFAULT_EH_COVER_HEIGHT,
        ...customHeaders ? { customHeaders } : {}
      });
    }
    const author = detail.uploader ? {
      key: { id: `uploader:${detail.uploader}`, host },
      handle: detail.uploader,
      displayName: detail.uploader,
      url: `${context.origin}/uploader/${encodeURIComponent(detail.uploader)}`
    } : void 0;
    const actions = context.scope === "account" ? [
      {
        action: detail.isFavorited ? "Unbookmark" : "Bookmark",
        active: detail.isFavorited,
        enabled: true,
        ...detail.favoritesCount !== null ? { count: detail.favoritesCount } : {},
        actionToken: `${detail.gid}/${detail.token}`
      }
    ] : void 0;
    return {
      key,
      ...author ? { author } : {},
      createdAt: detail.postedAt,
      content: { format: "plain", value: `${primary}
${summary}` },
      detailType: "manga",
      showGalleryContent: true,
      url: `${context.origin}/g/${detail.gid}/${detail.token}/`,
      ...media.length ? { media } : {},
      ...actions ? { actions } : {}
    };
  }
  function mapCommentToTimelineItem(comment, gid, origin) {
    const host = extractHostFromOrigin(origin);
    const subtitleParts = [];
    if (comment.isUploader) subtitleParts.push("Uploader");
    if (comment.score) subtitleParts.push(`Score ${comment.score}`);
    const post = {
      key: { id: `comment:${gid}:${comment.id}`, host },
      author: {
        key: { id: `uploader:${comment.author}`, host },
        handle: comment.author,
        displayName: comment.author,
        url: `${origin}/uploader/${encodeURIComponent(comment.author)}`
      },
      ...subtitleParts.length ? { authorSubtitle: subtitleParts.join(" \xB7 ") } : {},
      createdAt: comment.postedAt,
      content: { format: "html", value: sanitizeCommentHtml(comment.bodyHtml, origin) }
    };
    return { type: "post", post };
  }

  // src/services/discovery.ts
  function buildQueryString(params) {
    const parts = [];
    for (const [k, v] of params) {
      if (v !== void 0 && v !== null && v !== "") {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
    }
    return parts.length ? `?${parts.join("&")}` : "";
  }
  function formatTagQuery(namespace, tag) {
    const cleanTag = tag.trim().replace(/"/g, "");
    const cleanNs = namespace.trim().toLowerCase();
    const value = /\s/.test(cleanTag) ? `"${cleanTag}$"` : `${cleanTag}$`;
    return cleanNs ? `${cleanNs}:${value}` : value;
  }
  function formatUploaderQuery(name) {
    const clean = name.trim().replace(/"/g, "");
    return `uploader:"${clean}$"`;
  }
  function accountStorageKey(context) {
    return `${extractHostFromOrigin(context.origin)}:${context.accountId || "guest"}`;
  }
  async function fetchGalleryListPage(context, url, opts) {
    const { response, credential, options } = await ehRequest(context, {
      url,
      guestForceExtended: context.scope === "guest"
    });
    const parsed = await parseGalleryListHtml(response.body, response.url || url, {
      isToplist: opts?.isToplist,
      currentToplistPage: opts?.currentToplistPage
    });
    const items = parsed.items.map((card) => ({
      type: "post",
      post: mapGalleryCardToPost(card, context, credential, options)
    }));
    if (opts?.isSinglePage || parsed.endReached || !parsed.nextCursor) {
      return { items, endReached: true };
    }
    return {
      items,
      olderCursor: parsed.nextCursor,
      endReached: false
    };
  }
  async function fetchDirectGalleryItem(context, gid, token) {
    const options = await readOptions();
    const detailUrl = `${context.origin}/g/${gid}/${token}/?p=0`;
    const { response, credential } = await ehRequest(context, { url: detailUrl });
    if (isContentWarningPage(response.body)) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.contentWarning",
          fallback: "\u8BE5\u753B\u5ECA\u5305\u542B\u5185\u5BB9\u8B66\u544A\uFF0C\u8BF7\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u5F00\u542F\u300C\u81EA\u52A8\u8DF3\u8FC7\u5185\u5BB9\u8B66\u544A\u300D"
        }
      });
    }
    const detail = await parseGalleryDetailHtml(response.body, gid, token, `${context.origin}/g/${gid}/${token}/`);
    const post = mapGalleryDetailToPost(detail, context, credential, options);
    return {
      items: [{ type: "post", post }],
      endReached: true
    };
  }
  var timelineService = {
    async page(request, context) {
      const options = await readOptions();
      const id = request.timelineId;
      const params = { ...request.parameters || {}, ...request.page?.parameters || {} };
      const cursor = request.page?.direction === "older" ? request.page.cursor : void 0;
      if (id === "popular") {
        return fetchGalleryListPage(context, `${context.origin}/popular`, { isSinglePage: true });
      }
      if (id === "toplist" || params.kind === "toplist" || id.startsWith("toplist_")) {
        const period = params.tl || options.defaultToplistPeriod || "15";
        const pageNum = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
        const url2 = `${EH_ORIGIN}/toplist.php${buildQueryString([
          ["tl", period],
          ["p", String(pageNum)]
        ])}`;
        return fetchGalleryListPage(context, url2, { isToplist: true, currentToplistPage: pageNum });
      }
      if (id === "favorites" || id.startsWith("fav_") || params.kind === "favorites") {
        const favcat = params.favcat ?? (id.startsWith("fav_") ? id.slice(4) : void 0);
        const url2 = `${context.origin}/favorites.php${buildQueryString([
          ["favcat", favcat],
          ["next", cursor]
        ])}`;
        return fetchGalleryListPage(context, url2);
      }
      if (id === "watched" || params.kind === "watched") {
        const url2 = `${context.origin}/watched${buildQueryString([["next", cursor]])}`;
        return fetchGalleryListPage(context, url2);
      }
      if (id.startsWith("cat_") || params.f_cats !== void 0) {
        const fCats = params.f_cats;
        const url2 = `${context.origin}/${buildQueryString([
          ["f_cats", fCats],
          ["next", cursor]
        ])}`;
        return fetchGalleryListPage(context, url2);
      }
      const url = `${context.origin}/${buildQueryString([
        ["f_cats", options.excludedCats > 0 ? String(options.excludedCats) : void 0],
        ["next", cursor]
      ])}`;
      return fetchGalleryListPage(context, url);
    }
  };
  var tabCatalogService = {
    async page(_request, context) {
      const cacheKey = accountStorageKey(context);
      let favNames = null;
      let favCounts = null;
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
      const accountItems = [
        {
          id: "favorites",
          title: { key: "catalog.favorites.all", fallback: "\u5168\u90E8\u6536\u85CF" },
          icon: "Bookmark",
          display: "Grid",
          parameters: { kind: "favorites" }
        },
        {
          id: "watched",
          title: { key: "catalog.watched", fallback: "\u5173\u6CE8\u5217\u8868 (Watched)" },
          icon: "Heart",
          display: "Grid",
          parameters: { kind: "watched" }
        },
        ...resolvedNames.map((name, idx) => {
          const suffix = favCounts && typeof favCounts[idx] === "number" ? ` (${favCounts[idx]})` : "";
          return {
            id: `fav_${idx}`,
            title: { value: `${name}${suffix}` },
            icon: "Bookmark",
            display: "Grid",
            parameters: { kind: "favorites", favcat: String(idx) }
          };
        })
      ];
      const toplistItems = [
        {
          id: "toplist_15",
          title: { key: "catalog.toplist.yesterday", fallback: "\u6628\u65E5\u6392\u884C" },
          icon: "World",
          display: "Grid",
          parameters: { kind: "toplist", tl: "15" }
        },
        {
          id: "toplist_13",
          title: { key: "catalog.toplist.month", fallback: "\u8FD1\u4E00\u6708\u6392\u884C" },
          icon: "World",
          display: "Grid",
          parameters: { kind: "toplist", tl: "13" }
        },
        {
          id: "toplist_12",
          title: { key: "catalog.toplist.year", fallback: "\u8FD1\u4E00\u5E74\u6392\u884C" },
          icon: "World",
          display: "Grid",
          parameters: { kind: "toplist", tl: "12" }
        },
        {
          id: "toplist_11",
          title: { key: "catalog.toplist.all", fallback: "\u5386\u53F2\u603B\u699C" },
          icon: "World",
          display: "Grid",
          parameters: { kind: "toplist", tl: "11" }
        }
      ];
      const categoryItems = EH_CATEGORIES.map((cat) => ({
        id: `cat_${cat.id}`,
        title: { key: cat.labelKey, fallback: cat.name },
        icon: "Channel",
        display: "Grid",
        parameters: { f_cats: String(ALL_CATS_MASK ^ cat.bit) }
      }));
      return {
        items: [
          {
            id: "account",
            title: { key: "catalog.section.account", fallback: "\u6211\u7684\u6536\u85CF\u4E0E\u5173\u6CE8" },
            timelines: { items: accountItems, endReached: true }
          },
          {
            id: "toplists",
            title: { key: "catalog.section.toplists", fallback: "\u6392\u884C\u699C" },
            timelines: { items: toplistItems, endReached: true }
          },
          {
            id: "categories",
            title: { key: "catalog.section.categories", fallback: "\u6309\u5206\u7C7B\u6D4F\u89C8" },
            timelines: { items: categoryItems, endReached: true }
          }
        ],
        endReached: true
      };
    }
  };
  var timelinePageService = {
    async load(request, context) {
      const params = request.page?.parameters || {};
      const cursor = request.page?.direction === "older" ? request.page.cursor : void 0;
      if (request.pageId === "tag") {
        const ns = params.namespace || "";
        const tag = params.tag || "";
        if (!tag.trim()) {
          throw flare.error({ code: "Validation", message: { value: "Missing tag parameter" } });
        }
        const query = formatTagQuery(ns, tag);
        const url = `${context.origin}/${buildQueryString([
          ["f_search", query],
          ["next", cursor]
        ])}`;
        return fetchGalleryListPage(context, url);
      }
      if (request.pageId === "category") {
        const fCats = params.f_cats || "0";
        const url = `${context.origin}/${buildQueryString([
          ["f_cats", fCats],
          ["next", cursor]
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
          ["next", cursor]
        ])}`;
        return fetchGalleryListPage(context, url);
      }
      throw flare.error({
        code: "NotFound",
        message: { value: `Unknown timelinePage: ${request.pageId}` }
      });
    }
  };
  var searchService = {
    async searchPage(request, context) {
      const rawQuery = (request.query || "").trim();
      const host = extractHostFromOrigin(context.origin);
      if (request.tabId === "uploaders") {
        if (!rawQuery) return { items: [], endReached: true };
        const cleanName = rawQuery.replace(/^uploader:/i, "").replace(/^"|"$/g, "").trim();
        if (!cleanName) return { items: [], endReached: true };
        const profile = {
          key: { id: `uploader:${cleanName}`, host },
          handle: cleanName,
          displayName: cleanName,
          url: `${context.origin}/uploader/${encodeURIComponent(cleanName)}`
        };
        return { items: [profile], endReached: true };
      }
      const directGallery = /^https?:\/\/(?:g\.)?(?:e-hentai|exhentai)\.org\/g\/(\d+)\/([0-9a-f]+)/i.exec(rawQuery);
      if (directGallery) {
        return fetchDirectGalleryItem(context, directGallery[1], directGallery[2].toLowerCase());
      }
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
              pagelist: [[gidNum, ptoken, pageNum]]
            }
          }
        });
        let tokenList = [];
        try {
          const parsed = JSON.parse(apiRes.body);
          tokenList = Array.isArray(parsed.tokenlist) ? parsed.tokenlist : [];
        } catch {
          throw flare.error({
            code: "InvalidResponse",
            message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
          });
        }
        const first = tokenList[0];
        if (!first || typeof first.token !== "string" || !first.token) {
          throw flare.error({
            code: "NotFound",
            message: { key: "error.galleryNotFound", fallback: "\u753B\u5ECA\u4E0D\u5B58\u5728\u6216\u5DF2\u88AB\u79FB\u9664" }
          });
        }
        return fetchDirectGalleryItem(context, String(first.gid ?? gidNum), first.token.toLowerCase());
      }
      const options = await readOptions();
      const filterId = request.filterId || "default";
      let fSearch = rawQuery;
      let fCats;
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
      const cursor = request.page?.direction === "older" ? request.page.cursor : void 0;
      const url = `${context.origin}/${buildQueryString([
        ["f_search", fSearch],
        ["f_cats", fCats],
        ["next", cursor]
      ])}`;
      return fetchGalleryListPage(context, url);
    }
  };
  var profileService = {
    async byId(request, context) {
      const host = extractHostFromOrigin(context.origin);
      const id = request.key.id;
      if (context.scope === "account" && context.accountId && id === context.accountId) {
        const credSnap = await readAccountCredential(context);
        const username = credSnap?.credential.username || `User #${id}`;
        return {
          key: { id, host },
          handle: username,
          displayName: username,
          ...credSnap?.credential.avatarUrl ? { avatarUrl: credSnap.credential.avatarUrl } : {},
          url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(id)}`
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
        url: `${context.origin}/uploader/${encodeURIComponent(uploaderName)}`
      };
    },
    async byHandle(request, context) {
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
            ...credSnap?.credential.avatarUrl ? { avatarUrl: credSnap.credential.avatarUrl } : {},
            url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(context.accountId)}`
          };
        }
      }
      return {
        key: { id: `uploader:${handle}`, host },
        handle,
        displayName: handle,
        url: `${context.origin}/uploader/${encodeURIComponent(handle)}`
      };
    },
    async timeline(request, context) {
      const tabId = request.tabId || "uploads";
      const cursor = request.page?.direction === "older" ? request.page.cursor : void 0;
      if (tabId === "favorites") {
        if (context.scope !== "account") {
          throw flare.error({
            code: "AuthenticationRequired",
            message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
          });
        }
        const url2 = `${context.origin}/favorites.php${buildQueryString([["next", cursor]])}`;
        return fetchGalleryListPage(context, url2);
      }
      if (tabId === "watched") {
        if (context.scope !== "account") {
          throw flare.error({
            code: "AuthenticationRequired",
            message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
          });
        }
        const url2 = `${context.origin}/watched${buildQueryString([["next", cursor]])}`;
        return fetchGalleryListPage(context, url2);
      }
      let uploaderName = null;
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
        ["next", cursor]
      ])}`;
      return fetchGalleryListPage(context, url);
    }
  };

  // src/cache.ts
  var DETAIL_FRESH_TTL_MS = 1e4;
  var MAX_GALLERY_CACHE = 40;
  var MAX_GALLERY_CACHE_BYTES = 512 * 1024;
  var MAX_NL_CACHE = 120;
  var MAX_CACHED_COMMENTS = 50;
  var CAS_MAX_ATTEMPTS = 3;
  function utf8ByteLength(str) {
    let bytes = 0;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      if (code <= 127) bytes += 1;
      else if (code <= 2047) bytes += 2;
      else if (code >= 55296 && code <= 56319) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    }
    return bytes;
  }
  function compactGalleryEntry(entry, now) {
    const next = { ...entry };
    if (next.freshDetail !== void 0 && (typeof next.freshDetailAt !== "number" || now - next.freshDetailAt >= DETAIL_FRESH_TTL_MS)) {
      delete next.freshDetail;
      delete next.freshDetailAt;
    }
    if (Array.isArray(next.comments) && next.comments.length > MAX_CACHED_COMMENTS) {
      next.comments = next.comments.slice(0, MAX_CACHED_COMMENTS);
      next.hasMoreComments = true;
    }
    if (Array.isArray(next.mpvItems)) {
      next.mpvItems = next.mpvItems.map((item) => ({ n: "", k: item.k }));
    }
    return next;
  }
  function isConflictError(err) {
    return Boolean(err && typeof err === "object" && err.code === "storage.conflict");
  }
  function isQuotaOrStorageError(err) {
    const code = err && typeof err === "object" ? err.code : void 0;
    return typeof code === "string" && code.startsWith("storage.");
  }
  function computeEvictionKeys(values, keepKey, maxEntries) {
    const keys = Object.keys(values).filter((k) => k !== keepKey);
    const allowedOthers = Math.max(0, maxEntries - 1);
    if (keys.length <= allowedOthers) return [];
    keys.sort((a, b) => {
      const ta = typeof values[a]?.updatedAt === "number" ? values[a].updatedAt : 0;
      const tb = typeof values[b]?.updatedAt === "number" ? values[b].updatedAt : 0;
      return ta - tb;
    });
    return keys.slice(0, keys.length - allowedOthers);
  }
  function galleryCacheKey(origin, gid, token) {
    const host = origin.replace(/^https:\/\//i, "").toLowerCase();
    return `${host}:${gid}:${token}`;
  }
  async function readGalleryCache(key) {
    try {
      const snap = await flare.storage.open(NS_GALLERY).read([key]);
      const raw = snap.values[key];
      if (!raw || typeof raw !== "object") return null;
      return raw;
    } catch {
      return null;
    }
  }
  async function upsertGalleryCache(key, updater) {
    const store = flare.storage.open(NS_GALLERY);
    for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
      try {
        const snap = await store.read();
        const now = Date.now();
        const prev = snap.values[key] ?? null;
        const rawNext = updater(prev);
        const entry = compactGalleryEntry(
          {
            ...rawNext,
            updatedAt: typeof rawNext.updatedAt === "number" && Number.isFinite(rawNext.updatedAt) ? rawNext.updatedAt : now
          },
          now
        );
        const allValues = snap.values;
        const removeSet = new Set(computeEvictionKeys(allValues, key, MAX_GALLERY_CACHE));
        const setMap = { [key]: entry };
        const remainingEntries = [];
        let totalBytes = utf8ByteLength(JSON.stringify(entry)) + utf8ByteLength(key) + 16;
        for (const existingKey of Object.keys(allValues)) {
          if (existingKey === key || removeSet.has(existingKey)) continue;
          const existing = allValues[existingKey];
          if (!existing || typeof existing !== "object") {
            removeSet.add(existingKey);
            continue;
          }
          const hadExpiredFresh = existing.freshDetail !== void 0 && (typeof existing.freshDetailAt !== "number" || now - existing.freshDetailAt >= DETAIL_FRESH_TTL_MS);
          const compacted = hadExpiredFresh ? compactGalleryEntry(existing, now) : existing;
          const size = utf8ByteLength(JSON.stringify(compacted)) + utf8ByteLength(existingKey) + 16;
          if (hadExpiredFresh) {
            setMap[existingKey] = compacted;
          }
          totalBytes += size;
          remainingEntries.push({
            k: existingKey,
            updatedAt: typeof compacted.updatedAt === "number" ? compacted.updatedAt : 0,
            bytes: size
          });
        }
        if (totalBytes > MAX_GALLERY_CACHE_BYTES) {
          remainingEntries.sort((a, b) => a.updatedAt - b.updatedAt);
          for (const item of remainingEntries) {
            if (totalBytes <= MAX_GALLERY_CACHE_BYTES) break;
            removeSet.add(item.k);
            delete setMap[item.k];
            totalBytes -= item.bytes;
          }
        }
        const remove = Array.from(removeSet);
        await store.write(
          remove.length ? { set: setMap, remove } : { set: setMap },
          { expectedRevision: snap.revision }
        );
        return;
      } catch (err) {
        if (isConflictError(err) && attempt + 1 < CAS_MAX_ATTEMPTS) continue;
        if (isQuotaOrStorageError(err)) return;
        return;
      }
    }
  }
  function nlCacheKey(gid, page) {
    return `${gid}:${page}`;
  }
  async function readNlToken(gid, page) {
    const key = nlCacheKey(gid, page);
    try {
      const snap = await flare.storage.open(NS_NL).read([key]);
      const entry = snap.values[key];
      if (entry && typeof entry.nl === "string" && entry.nl.length > 0) {
        return entry.nl;
      }
    } catch {
    }
    return null;
  }
  async function writeNlToken(gid, page, nl) {
    const key = nlCacheKey(gid, page);
    const store = flare.storage.open(NS_NL);
    for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
      try {
        const snap = await store.read();
        if (nl === null || nl === "") {
          if (!Object.prototype.hasOwnProperty.call(snap.values, key)) return;
          await store.write({ remove: [key] }, { expectedRevision: snap.revision });
          return;
        }
        const entry = { nl, updatedAt: Date.now() };
        const remove = computeEvictionKeys(snap.values, key, MAX_NL_CACHE);
        await store.write(
          remove.length ? { set: { [key]: entry }, remove } : { set: { [key]: entry } },
          { expectedRevision: snap.revision }
        );
        return;
      } catch (err) {
        if (isConflictError(err) && attempt + 1 < CAS_MAX_ATTEMPTS) continue;
        if (isQuotaOrStorageError(err)) return;
        return;
      }
    }
  }

  // src/parsers/page.ts
  function asString3(v) {
    return typeof v === "string" ? v.trim() : "";
  }
  function is509Url(url) {
    if (!url) return false;
    return /\/509\.gif(?:[?#]|$)/i.test(url);
  }
  async function parseImagePageHtml(html, baseUrl) {
    const extracted = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        imgSrc: { selector: "#img", extract: "attr", name: "src", absoluteUrl: true },
        imgStyle: { selector: "#img", extract: "attr", name: "style" },
        imgWidth: { selector: "#img", extract: "attr", name: "width" },
        imgHeight: { selector: "#img", extract: "attr", name: "height" },
        loadFailOnclick: { selector: "#loadfail", extract: "attr", name: "onclick" },
        fullImgI7: { selector: "#i7 a[href*='fullimg']", extract: "attr", name: "href", absoluteUrl: true },
        fullImgI6: { selector: "#i6 a[href*='fullimg']", extract: "attr", name: "href", absoluteUrl: true }
      }
    });
    const imageUrl = normalizeHttpsUrl(asString3(extracted.imgSrc)) || "";
    const is509 = is509Url(imageUrl) || html.includes("509.gif") || html.includes("You have temporarily reached the limit for how many images");
    const onclick = asString3(extracted.loadFailOnclick);
    const nlMatch = /nl\(\s*'([^']+)'\s*\)/i.exec(onclick) || /nl\(\s*"([^"]+)"\s*\)/i.exec(onclick);
    const nlToken = nlMatch && nlMatch[1].trim() ? nlMatch[1].trim() : null;
    const fullImgUrl = normalizeHttpsUrl(asString3(extracted.fullImgI7)) || normalizeHttpsUrl(asString3(extracted.fullImgI6)) || null;
    const dims = extractDimensions([
      { style: asString3(extracted.imgStyle), width: asString3(extracted.imgWidth), height: asString3(extracted.imgHeight) }
    ]);
    return {
      imageUrl,
      nlToken,
      fullImgUrl,
      ...dims ? { width: dims.width, height: dims.height } : {},
      is509
    };
  }
  function extractBalancedJsonArray(source, startBracketIndex) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startBracketIndex; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "[") {
        depth += 1;
      } else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          return source.slice(startBracketIndex, i + 1);
        }
      }
    }
    return null;
  }
  function parseMpvPageHtml(html) {
    const keyMatch = /var\s+mpvkey\s*=\s*["']([^"']+)["']/i.exec(html);
    if (!keyMatch || !keyMatch[1].trim()) return null;
    const listAssign = /var\s+imagelist\s*=\s*\[/i.exec(html);
    if (!listAssign) return null;
    const bracketIdx = listAssign.index + listAssign[0].length - 1;
    const jsonSlice = extractBalancedJsonArray(html, bracketIdx);
    if (!jsonSlice) return null;
    try {
      const parsed = JSON.parse(jsonSlice);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      const imagelist = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const obj = item;
        const k = typeof obj.k === "string" ? obj.k.trim() : "";
        if (!k) continue;
        const n = typeof obj.n === "string" ? obj.n : "";
        const t = typeof obj.t === "string" ? obj.t : void 0;
        imagelist.push(t ? { n, k, t } : { n, k });
      }
      if (!imagelist.length) return null;
      return { mpvkey: keyMatch[1].trim(), imagelist };
    } catch {
      return null;
    }
  }
  function parseMpvDispatchJson(body) {
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      throw flare.error({
        code: "InvalidResponse",
        message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
      });
    }
    const error = typeof data.error === "string" && data.error.trim() ? data.error.trim() : null;
    const rawImage = typeof data.i === "string" ? data.i.trim() : "";
    const imageUrl = normalizeHttpsUrl(rawImage) || "";
    const rawFull = typeof data.lf === "string" && data.lf.trim() ? data.lf.trim() : null;
    const nlToken = typeof data.s === "string" && data.s.trim() ? data.s.trim() : null;
    const is509 = is509Url(rawImage) || is509Url(imageUrl);
    const dims = extractDimensions([
      {
        width: typeof data.xres === "number" || typeof data.xres === "string" ? String(data.xres) : null,
        height: typeof data.yres === "number" || typeof data.yres === "string" ? String(data.yres) : null
      }
    ]);
    return {
      imageUrl,
      fullImgPath: rawFull,
      nlToken,
      ...dims ? { width: dims.width, height: dims.height } : {},
      is509,
      error
    };
  }

  // src/services/manga.ts
  function parseGalleryKeyId(rawId) {
    const m = /^(\d+)\/([0-9a-f]+)$/i.exec((rawId || "").trim());
    if (!m) {
      throw flare.error({
        code: "Validation",
        message: { value: `Invalid gallery key: ${rawId}` }
      });
    }
    return { gid: m[1], token: m[2].toLowerCase() };
  }
  function galleryDetailUrl(origin, gid, token, pageIndex) {
    return `${origin}/g/${gid}/${token}/?p=${pageIndex}`;
  }
  function resolveThumbChunkOffset(thumbs, targetOffset, totalCount) {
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
  async function fetchGalleryThumbsPage(context, gid, token, galleryPage) {
    const url = galleryDetailUrl(context.origin, gid, token, galleryPage);
    const { response } = await ehRequest(context, { url });
    if (isContentWarningPage(response.body)) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.contentWarning",
          fallback: "\u8BE5\u753B\u5ECA\u5305\u542B\u5185\u5BB9\u8B66\u544A\uFF0C\u8BF7\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u5F00\u542F\u300C\u81EA\u52A8\u8DF3\u8FC7\u5185\u5BB9\u8B66\u544A\u300D"
        }
      });
    }
    return parseGalleryThumbnailsHtml(response.body, `${context.origin}/g/${gid}/${token}/`);
  }
  async function fetchAndCacheGalleryDetail(context, gid, token, markFresh) {
    const options = await readOptions();
    const url = galleryDetailUrl(context.origin, gid, token, 0);
    const { response, credential } = await ehRequest(context, { url });
    if (isContentWarningPage(response.body)) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.contentWarning",
          fallback: "\u8BE5\u753B\u5ECA\u5305\u542B\u5185\u5BB9\u8B66\u544A\uFF0C\u8BF7\u5728\u63D2\u4EF6\u8BBE\u7F6E\u4E2D\u5F00\u542F\u300C\u81EA\u52A8\u8DF3\u8FC7\u5185\u5BB9\u8B66\u544A\u300D"
        }
      });
    }
    const canonicalUrl = `${context.origin}/g/${gid}/${token}/`;
    const detail = await parseGalleryDetailHtml(response.body, gid, token, canonicalUrl);
    const cacheKey = galleryCacheKey(context.origin, gid, token);
    const pageSize = detail.page0Thumbs.length > 0 ? detail.page0Thumbs.length : 20;
    const now = Date.now();
    await upsertGalleryCache(cacheKey, (prev) => {
      const pageSizeChanged = typeof prev?.pageSize === "number" && detail.page0Thumbs.length > 0 && prev.pageSize !== detail.page0Thumbs.length;
      const thumbsByPage = !pageSizeChanged && prev?.thumbsByPage ? { ...prev.thumbsByPage } : {};
      if (detail.page0Thumbs.length > 0) {
        thumbsByPage["0"] = detail.page0Thumbs;
      }
      const next = {
        ...prev || {},
        totalCount: detail.totalCount,
        pageSize: prev?.pageSize && detail.page0Thumbs.length === 0 ? prev.pageSize : pageSize,
        thumbsByPage,
        comments: detail.comments,
        hasMoreComments: detail.hasMoreComments,
        updatedAt: now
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
  function resolveRedirectLocation(rawLocation, baseUrl) {
    const trimmed = rawLocation.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("/")) {
      const originMatch = /^(https:\/\/[^/?#]+)/i.exec(baseUrl);
      if (!originMatch) return null;
      return `${originMatch[1]}${trimmed}`;
    }
    return normalizeHttpsUrl(trimmed);
  }
  function bodyContains509(body) {
    if (!body) return false;
    return body.includes("509.gif") || body.includes("You have temporarily reached the limit for how many images");
  }
  async function resolveOriginalRedirect(context, fullImgUrl) {
    try {
      const { response } = await ehRequest(context, {
        url: fullImgUrl,
        method: "GET",
        redirect: "manual",
        allowNonHtml: true
      });
      const loc = response.headers.location?.[0];
      if (loc) {
        if (is509Url(loc)) {
          throw flare.error({
            code: "RateLimited",
            message: {
              key: "error.limit509",
              fallback: "E-Hentai \u56FE\u50CF\u6D4F\u89C8\u914D\u989D\u5DF2\u8017\u5C3D\uFF08509 Image Limit\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5728\u8BBE\u7F6E\u4E2D\u5173\u95ED\u539F\u56FE"
            }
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
            fallback: "E-Hentai \u56FE\u50CF\u6D4F\u89C8\u914D\u989D\u5DF2\u8017\u5C3D\uFF08509 Image Limit\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5728\u8BBE\u7F6E\u4E2D\u5173\u95ED\u539F\u56FE"
          }
        });
      }
      return null;
    } catch (err) {
      if (err && typeof err === "object" && err.code === "RateLimited") {
        throw err;
      }
      return null;
    }
  }
  async function loadMpvData(context, gid, token, cacheKey) {
    try {
      const { response } = await ehRequest(context, { url: `${context.origin}/mpv/${gid}/${token}/` });
      const parsed = parseMpvPageHtml(response.body);
      if (!parsed) {
        await upsertGalleryCache(cacheKey, (prev) => ({
          totalCount: prev?.totalCount ?? 1,
          pageSize: prev?.pageSize ?? 20,
          thumbsByPage: prev?.thumbsByPage ?? {},
          ...prev || {},
          mpvUnavailable: true,
          updatedAt: Date.now()
        }));
        return null;
      }
      const compactItems = parsed.imagelist.map((item) => ({ n: "", k: item.k }));
      await upsertGalleryCache(cacheKey, (prev) => ({
        ...prev || {},
        totalCount: compactItems.length,
        pageSize: prev?.pageSize ?? 20,
        thumbsByPage: prev?.thumbsByPage ?? {},
        mpvUnavailable: false,
        mpvKey: parsed.mpvkey,
        mpvItems: compactItems,
        updatedAt: Date.now()
      }));
      return { mpvKey: parsed.mpvkey, mpvItems: compactItems };
    } catch (err) {
      const code = err && typeof err === "object" ? err.code : void 0;
      if (code === "AuthenticationRequired" || code === "ChallengeRequired" || code === "RateLimited") {
        throw err;
      }
      return null;
    }
  }
  var mangaService = {
    async detail(request, context) {
      const { gid, token } = parseGalleryKeyId(request.key.id);
      const cacheKey = galleryCacheKey(context.origin, gid, token);
      const cached = await readGalleryCache(cacheKey);
      if (cached?.freshDetail && typeof cached.freshDetailAt === "number" && Date.now() - cached.freshDetailAt < DETAIL_FRESH_TTL_MS) {
        const options2 = await readOptions();
        const credSnap = await readAccountCredential(context);
        return mapGalleryDetailToManga(cached.freshDetail, context, credSnap?.credential ?? null, options2);
      }
      const { detail, credential, options } = await fetchAndCacheGalleryDetail(context, gid, token, false);
      return mapGalleryDetailToManga(detail, context, credential, options);
    },
    async pages(request, context) {
      const { gid, token } = parseGalleryKeyId(request.chapterId || request.key.id);
      const options = await readOptions();
      const credSnap = await readAccountCredential(context);
      const credential = credSnap?.credential ?? null;
      const cacheKey = galleryCacheKey(context.origin, gid, token);
      const requestedOffset = typeof request.offset === "number" && request.offset >= 0 ? Math.trunc(request.offset) : 0;
      const requestedLimit = typeof request.limit === "number" && request.limit >= 1 ? Math.min(200, Math.trunc(request.limit)) : 40;
      let cached = await readGalleryCache(cacheKey);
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
          const totalCount2 = mpvItems.length;
          const start = Math.min(requestedOffset, Math.max(0, totalCount2 - 1));
          const end = Math.min(totalCount2, start + requestedLimit);
          const pages2 = [];
          for (let i = start; i < end; i += 1) {
            const item = mpvItems[i];
            const pageNum = i + 1;
            const payload = {
              m: "mpv",
              gid,
              token,
              p: pageNum,
              k: item.k,
              mk: mpvKey
            };
            pages2.push({
              id: String(pageNum),
              pageToken: JSON.stringify(payload)
            });
          }
          return {
            pages: pages2,
            offset: start,
            totalCount: totalCount2
          };
        }
      }
      let didRefreshDetail = false;
      if (!cached || !cached.totalCount || !cached.pageSize || !cached.thumbsByPage?.["0"]?.length) {
        await fetchAndCacheGalleryDetail(context, gid, token, false);
        cached = await readGalleryCache(cacheKey);
        didRefreshDetail = true;
      }
      const loadChunkFromCacheOrRemote = async () => {
        const totalCount2 = Math.max(1, cached?.totalCount ?? 1);
        const pageSize = Math.max(1, cached?.pageSize ?? 20);
        const clampedOffset = Math.min(requestedOffset, Math.max(0, totalCount2 - 1));
        const galleryPage = Math.floor(clampedOffset / pageSize);
        const cachedThumbs = cached?.thumbsByPage?.[String(galleryPage)];
        const cachedOffset = resolveThumbChunkOffset(cachedThumbs, clampedOffset, totalCount2);
        if (cachedThumbs && cachedOffset !== null) {
          return { thumbs: cachedThumbs, actualOffset: cachedOffset, totalCount: totalCount2 };
        }
        const fetchedThumbs = await fetchGalleryThumbsPage(context, gid, token, galleryPage);
        const fetchedOffset = resolveThumbChunkOffset(fetchedThumbs, clampedOffset, totalCount2);
        if (fetchedOffset === null) {
          return null;
        }
        await upsertGalleryCache(cacheKey, (prev) => ({
          ...prev || {},
          totalCount: prev?.totalCount ?? totalCount2,
          pageSize: prev?.pageSize ?? pageSize,
          thumbsByPage: {
            ...prev?.thumbsByPage || {},
            [String(galleryPage)]: fetchedThumbs
          },
          updatedAt: Date.now()
        }));
        return { thumbs: fetchedThumbs, actualOffset: fetchedOffset, totalCount: totalCount2 };
      };
      let resolved = await loadChunkFromCacheOrRemote();
      if (!resolved && !didRefreshDetail) {
        await fetchAndCacheGalleryDetail(context, gid, token, false);
        cached = await readGalleryCache(cacheKey);
        resolved = await loadChunkFromCacheOrRemote();
      }
      if (!resolved) {
        throw flare.error({
          code: "InvalidResponse",
          message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
        });
      }
      const { thumbs, actualOffset, totalCount } = resolved;
      const pages = thumbs.map((t) => {
        const payload = {
          m: "std",
          gid,
          token,
          p: t.pageNum,
          pt: t.ptoken
        };
        const thumbHeaders = t.previewUrl ? buildMediaCustomHeaders(t.previewUrl, context.origin, credential, options) : void 0;
        return {
          id: String(t.pageNum),
          pageToken: JSON.stringify(payload),
          ...t.previewUrl ? { previewUrl: t.previewUrl } : {},
          ...thumbHeaders ? { customHeaders: thumbHeaders } : {}
        };
      });
      return {
        pages,
        offset: actualOffset,
        totalCount
      };
    },
    async pageImage(request, context) {
      let payload;
      try {
        payload = JSON.parse(request.pageToken);
      } catch {
        throw flare.error({ code: "Validation", message: { value: "Invalid pageToken" } });
      }
      const isInitial = request.reason === "initial" || (request.attempt ?? 0) === 0;
      if (isInitial) {
        await writeNlToken(payload.gid, payload.p, null);
      }
      const activeNl = !isInitial && request.reason === "imageLoadFailed" ? await readNlToken(payload.gid, payload.p) : null;
      const options = await readOptions();
      if (payload.m === "mpv" && payload.k && payload.mk) {
        const apiUrl = context.origin === EX_ORIGIN ? `${EX_ORIGIN}/api.php` : `${API_ORIGIN}/api.php`;
        const callDispatch = async (mpvkey, nl) => {
          const { response: response2, credential: credential3 } = await ehRequest(context, {
            method: "POST",
            url: apiUrl,
            allowNonHtml: true,
            body: {
              type: "json",
              value: {
                method: "imagedispatch",
                gid: Number(payload.gid),
                page: payload.p,
                imgkey: payload.k,
                mpvkey,
                nl: nl || ""
              }
            }
          });
          return { parsed: parseMpvDispatchJson(response2.body), credential: credential3 };
        };
        const cacheKey = galleryCacheKey(context.origin, payload.gid, payload.token);
        const cachedMpv = await readGalleryCache(cacheKey);
        const activeMpvKey = cachedMpv?.mpvKey || payload.mk;
        let { parsed: parsed2, credential: credential2 } = await callDispatch(activeMpvKey, activeNl);
        if (parsed2.error) {
          const refreshed = await loadMpvData(context, payload.gid, payload.token, cacheKey);
          if (refreshed?.mpvKey && refreshed.mpvKey !== activeMpvKey) {
            ({ parsed: parsed2, credential: credential2 } = await callDispatch(refreshed.mpvKey, activeNl));
          }
        }
        if (parsed2.error) {
          throw flare.error({ code: "Remote", message: { value: parsed2.error } });
        }
        if (parsed2.is509) {
          throw flare.error({
            code: "RateLimited",
            message: {
              key: "error.limit509",
              fallback: "E-Hentai \u56FE\u50CF\u6D4F\u89C8\u914D\u989D\u5DF2\u8017\u5C3D\uFF08509 Image Limit\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5728\u8BBE\u7F6E\u4E2D\u5173\u95ED\u539F\u56FE"
            }
          });
        }
        if (parsed2.nlToken) {
          await writeNlToken(payload.gid, payload.p, parsed2.nlToken);
        }
        let finalUrl2 = parsed2.imageUrl;
        let usedOriginal2 = false;
        if (options.loadOriginal && context.scope === "account" && parsed2.fullImgPath) {
          const fullUrl = parsed2.fullImgPath.startsWith("http") ? parsed2.fullImgPath : `${context.origin}/${parsed2.fullImgPath.replace(/^\/+/, "")}`;
          const resolved = await resolveOriginalRedirect(context, fullUrl);
          if (resolved) {
            finalUrl2 = resolved;
            usedOriginal2 = true;
          }
        }
        if (!finalUrl2) {
          throw flare.error({
            code: "InvalidResponse",
            message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
          });
        }
        const customHeaders2 = buildMediaCustomHeaders(finalUrl2, context.origin, credential2, options);
        return {
          id: `${payload.gid}-${payload.p}`,
          type: "image",
          url: finalUrl2,
          ...!usedOriginal2 && parsed2.width && parsed2.height ? { width: parsed2.width, height: parsed2.height } : {},
          ...customHeaders2 ? { customHeaders: customHeaders2 } : {}
        };
      }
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
            fallback: "E-Hentai \u56FE\u50CF\u6D4F\u89C8\u914D\u989D\u5DF2\u8017\u5C3D\uFF08509 Image Limit\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u5728\u8BBE\u7F6E\u4E2D\u5173\u95ED\u539F\u56FE"
          }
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
          message: { key: "error.invalidResponse", fallback: "\u7AD9\u70B9\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u7ED3\u6784" }
        });
      }
      const customHeaders = buildMediaCustomHeaders(finalUrl, context.origin, credential, options);
      return {
        id: `${payload.gid}-${payload.p}`,
        type: "image",
        url: finalUrl,
        ...!usedOriginal && parsed.width && parsed.height ? { width: parsed.width, height: parsed.height } : {},
        ...customHeaders ? { customHeaders } : {}
      };
    },
    async comments(request, context) {
      if (request.page?.direction === "older") {
        return { items: [], endReached: true };
      }
      const { gid, token } = parseGalleryKeyId(request.key.id);
      const cacheKey = galleryCacheKey(context.origin, gid, token);
      const cached = await readGalleryCache(cacheKey);
      if (cached?.comments && !cached.hasMoreComments) {
        return {
          items: cached.comments.map((c) => mapCommentToTimelineItem(c, gid, context.origin)),
          endReached: true
        };
      }
      const url = `${context.origin}/g/${gid}/${token}/?hc=1`;
      const { response } = await ehRequest(context, { url });
      const { comments } = await parseGalleryCommentsHtml(response.body, `${context.origin}/g/${gid}/${token}/`);
      return {
        items: comments.map((c) => mapCommentToTimelineItem(c, gid, context.origin)),
        endReached: true
      };
    }
  };
  var postService = {
    async mutate(request, context) {
      if (context.scope !== "account") {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
        });
      }
      if (request.action !== "Bookmark" && request.action !== "Unbookmark") {
        throw flare.error({
          code: "Unsupported",
          message: { value: `Unsupported action: ${request.action}` }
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
          Referer: `${context.origin}/g/${gid}/${token}/`
        },
        body: {
          type: "form",
          values: isAdd ? {
            favcat: String(options.defaultFavSlot),
            favnote: "",
            apply: "Add to Favorites",
            update: "1"
          } : {
            favcat: "favdel",
            favnote: "",
            apply: "Apply Changes",
            update: "1"
          }
        }
      });
      if (response.status !== 200 || response.body.includes("You must be logged in")) {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.authRequired", fallback: "\u767B\u5F55\u51ED\u8BC1\u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6216\u5BFC\u5165\u6709\u6548 Cookie" }
        });
      }
      const { detail, credential } = await fetchAndCacheGalleryDetail(context, gid, token, true);
      const post = mapGalleryDetailToPost(detail, context, credential, options);
      return { type: "updatedPost", post };
    }
  };

  // src/plugin.ts
  defineFlareSocialPlugin({
    login: authLoginHandlers,
    capabilities: {
      timeline: timelineService,
      tabCatalog: tabCatalogService,
      timelinePage: timelinePageService,
      search: searchService,
      profile: profileService,
      manga: mangaService,
      post: postService,
      sessionChallenge: sessionChallengeService,
      accountCapabilities: accountCapabilitiesService
    }
  });
})();
