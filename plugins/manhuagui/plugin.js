"use strict";
(() => {
  // src/options.ts
  var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  var ACCEPT_LANGUAGE = "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7";
  var PRIMARY_CDN = "https://i.hamreus.com";
  var SECONDARY_CDN = "https://cf.hamreus.com";
  var DEFAULT_OPTIONS = {
    showR18: false,
    imageCdn: "auto",
    readingDirection: "rtl"
  };
  function normalizeImageCdn(value) {
    return value === "i" || value === "cf" || value === "auto" ? value : "auto";
  }
  function normalizeReadingDirection(value) {
    return value === "rtl" || value === "ltr" || value === "webtoon" ? value : "rtl";
  }
  function orderedCdnBases(preference) {
    return preference === "cf" ? [SECONDARY_CDN, PRIMARY_CDN] : [PRIMARY_CDN, SECONDARY_CDN];
  }
  function buildImageHeaders(origin) {
    return {
      Referer: `${origin}/`,
      "User-Agent": USER_AGENT,
      "Accept-Language": ACCEPT_LANGUAGE
    };
  }
  async function loadPluginOptions() {
    try {
      const store = flare.storage.open("options");
      const snapshot = await store.read(["showR18", "imageCdn", "readingDirection"]);
      return {
        showR18: snapshot.values.showR18 === true,
        imageCdn: normalizeImageCdn(snapshot.values.imageCdn),
        readingDirection: normalizeReadingDirection(snapshot.values.readingDirection)
      };
    } catch {
      return { ...DEFAULT_OPTIONS };
    }
  }

  // src/http.ts
  var MAX_REDIRECT_HOPS = 5;
  function originOfUrl(url) {
    const match = /^(https:\/\/[^/?#]+)/i.exec(url);
    return match ? match[1].toLowerCase() : "";
  }
  function hostOfOrigin(origin) {
    return origin.replace(/^https:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  }
  function parseRetryAfter(headers) {
    const raw = headers["retry-after"]?.[0];
    if (!raw) return void 0;
    const seconds = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(seconds) || seconds < 0) return void 0;
    return Math.min(seconds, 604800);
  }
  function isRedirectStatus(status) {
    return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
  }
  async function fetchManhuaguiHtml(url, context, options, referer) {
    let currentUrl = url;
    const cookies = options.showR18 ? [{ name: "isAdult", value: "1" }] : void 0;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      let response;
      try {
        response = await flare.http.request({
          method: "GET",
          url: currentUrl,
          headers: {
            "User-Agent": USER_AGENT,
            "Accept-Language": ACCEPT_LANGUAGE,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            Referer: referer ?? `${context.origin}/`
          },
          cookies,
          redirect: "manual"
        });
      } catch (error) {
        const code = error && typeof error === "object" ? error.code : void 0;
        if (code === "host.unavailable") {
          throw flare.error({
            code: "Network",
            message: {
              key: "error.network",
              fallback: "\u65E0\u6CD5\u8FDE\u63A5\u5230\u6F2B\u753B\u67DC\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u4EE3\u7406\u8BBE\u7F6E"
            }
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
              fallback: "\u8BBF\u95EE\u88AB\u6F2B\u753B\u67DC\u62D2\u7EDD\u6216\u89E6\u53D1\u9A8C\u8BC1\uFF08HTTP {status}\uFF09\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC/\u4EE3\u7406",
              args: { status: response.status }
            },
            remoteCode: String(response.status)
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
            fallback: "\u672A\u627E\u5230\u5BF9\u5E94\u7684\u6F2B\u753B\u6216\u7AE0\u8282"
          },
          remoteCode: "404"
        });
      }
      if (response.status === 429) {
        throw flare.error({
          code: "RateLimited",
          message: {
            key: "error.rateLimited",
            fallback: "\u8BF7\u6C42\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5"
          },
          retryAfterSeconds: parseRetryAfter(response.headers) ?? 15,
          remoteCode: "429"
        });
      }
      if (response.status === 403 || response.status === 503) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.blocked",
            fallback: "\u8BBF\u95EE\u88AB\u6F2B\u753B\u67DC\u62D2\u7EDD\u6216\u89E6\u53D1\u9A8C\u8BC1\uFF08HTTP {status}\uFF09\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC/\u4EE3\u7406",
            args: { status: response.status }
          },
          remoteCode: String(response.status)
        });
      }
      if (response.status < 200 || response.status >= 300) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.blocked",
            fallback: "\u8BBF\u95EE\u88AB\u6F2B\u753B\u67DC\u62D2\u7EDD\u6216\u89E6\u53D1\u9A8C\u8BC1\uFF08HTTP {status}\uFF09\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC/\u4EE3\u7406",
            args: { status: response.status }
          },
          remoteCode: String(response.status)
        });
      }
      const finalUrl = response.url || currentUrl;
      const finalOrigin = originOfUrl(finalUrl) || context.origin;
      return {
        html: response.body,
        url: finalUrl,
        origin: finalOrigin
      };
    }
    throw flare.error({
      code: "Remote",
      message: {
        key: "error.invalidResponse",
        fallback: "\u6F2B\u753B\u67DC\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u5185\u5BB9"
      }
    });
  }

  // src/lzstring.ts
  var BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
  var BASE64_REVERSE = /* @__PURE__ */ Object.create(null);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    BASE64_REVERSE[BASE64_ALPHABET.charAt(i)] = i;
  }
  function getBase64Value(input, index) {
    const ch = input.charAt(index);
    const value = BASE64_REVERSE[ch];
    if (value === void 0) {
      throw new Error(`Invalid LZString base64 character at index ${index}`);
    }
    return value;
  }
  function decompressFromBase64(input) {
    if (!input) return "";
    const length = input.length;
    const resetValue = 32;
    const dictionary = ["0", "1", "2"];
    const result = [];
    let dataVal = getBase64Value(input, 0);
    let dataPosition = resetValue;
    let dataIndex = 1;
    function readBits(bitCount) {
      let bits = 0;
      const maxPower = 1 << bitCount;
      let power = 1;
      while (power !== maxPower) {
        const resb = dataVal & dataPosition;
        dataPosition >>= 1;
        if (dataPosition === 0) {
          dataPosition = resetValue;
          dataVal = dataIndex < length ? getBase64Value(input, dataIndex) : 0;
          dataIndex += 1;
        }
        bits |= (resb > 0 ? 1 : 0) * power;
        power <<= 1;
      }
      return bits;
    }
    let enlargeIn = 4;
    let numBits = 3;
    const firstMarker = readBits(2);
    let firstChar;
    if (firstMarker === 0) {
      firstChar = String.fromCharCode(readBits(8));
    } else if (firstMarker === 1) {
      firstChar = String.fromCharCode(readBits(16));
    } else if (firstMarker === 2) {
      return "";
    } else {
      throw new Error("Invalid LZString header");
    }
    dictionary.push(firstChar);
    let w = firstChar;
    result.push(firstChar);
    while (true) {
      if (dataIndex > length + 1) {
        throw new Error("LZString stream overflow");
      }
      let cc = readBits(numBits);
      if (cc === 0) {
        dictionary.push(String.fromCharCode(readBits(8)));
        cc = dictionary.length - 1;
        enlargeIn -= 1;
      } else if (cc === 1) {
        dictionary.push(String.fromCharCode(readBits(16)));
        cc = dictionary.length - 1;
        enlargeIn -= 1;
      } else if (cc === 2) {
        return result.join("");
      }
      if (enlargeIn === 0) {
        enlargeIn = 1 << numBits;
        numBits += 1;
      }
      let entry;
      if (cc < dictionary.length) {
        entry = dictionary[cc];
      } else if (cc === dictionary.length) {
        entry = w + w.charAt(0);
      } else {
        throw new Error("Invalid LZString dictionary index");
      }
      result.push(entry);
      dictionary.push(w + entry.charAt(0));
      enlargeIn -= 1;
      w = entry;
      if (enlargeIn === 0) {
        enlargeIn = 1 << numBits;
        numBits += 1;
      }
    }
  }

  // src/unpacker.ts
  var WINDOW_PACKED_SCRIPT_REGEX = /window\[[^\]]+\]\s*\(\s*(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
  var EVAL_PACKED_SCRIPT_REGEX = /\beval\s*\(\s*(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
  var PACKED_SCRIPT_FALLBACK_REGEX = /(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
  var LZ_DICTIONARY_CALL_REGEX = /['"]([0-9A-Za-z+/=]+)['"]\[['"][^'"]+['"]\]\(['"][^'"]*['"]\)/;
  var PACKED_ARGS_REGEX = /\}\(\s*'((?:\\[\s\S]|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\[\s\S]|[^'\\])*)'\.split\(\s*['"]\|['"]\s*\)/;
  function parseRadix(token, radix) {
    if (!token || radix < 2 || radix > 62) return -1;
    let value = 0;
    for (let i = 0; i < token.length; i += 1) {
      const code = token.charCodeAt(i);
      let digit = -1;
      if (code >= 48 && code <= 57) {
        digit = code - 48;
      } else if (code >= 97 && code <= 122) {
        digit = code - 97 + 10;
      } else if (code >= 65 && code <= 90) {
        digit = code - 65 + 36;
      }
      if (digit < 0 || digit >= radix) return -1;
      value = value * radix + digit;
    }
    return value;
  }
  function unescapeSingleQuotedJsString(raw) {
    let out = "";
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw.charAt(i);
      if (ch === "\\" && i + 1 < raw.length) {
        const next = raw.charAt(i + 1);
        if (next === "'" || next === "\\") {
          out += next;
          i += 1;
          continue;
        }
        if (next === "n") {
          out += "\n";
          i += 1;
          continue;
        }
        if (next === "r") {
          out += "\r";
          i += 1;
          continue;
        }
        if (next === "t") {
          out += "	";
          i += 1;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }
  function unpackDeanEdwards(packedScript) {
    const expanded = packedScript.replace(LZ_DICTIONARY_CALL_REGEX, (_full, b64) => {
      const decoded = decompressFromBase64(b64).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      return `'${decoded}'.split('|')`;
    });
    const argsMatch = PACKED_ARGS_REGEX.exec(expanded);
    if (!argsMatch) {
      throw new Error("Could not parse packed script arguments");
    }
    const payload = unescapeSingleQuotedJsString(argsMatch[1]);
    const radix = Number.parseInt(argsMatch[2], 10);
    const dictRaw = unescapeSingleQuotedJsString(argsMatch[4]);
    const dictionary = dictRaw.split("|");
    if (!Number.isFinite(radix) || radix < 2 || radix > 62) {
      throw new Error(`Unsupported packed radix: ${argsMatch[2]}`);
    }
    return payload.replace(/\b[0-9a-zA-Z]+\b/g, (word) => {
      const index = parseRadix(word, radix);
      if (index < 0 || index >= dictionary.length) return word;
      const replacement = dictionary[index];
      return replacement !== void 0 && replacement !== "" ? replacement : word;
    });
  }
  function extractBalancedJsonObject(source) {
    const start = source.indexOf("{");
    if (start < 0) {
      throw new Error("No JSON object found in unpacked chapter script");
    }
    let depth = 0;
    let inString = false;
    let quoteChar = "";
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
      const ch = source.charAt(i);
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quoteChar) {
          inString = false;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        inString = true;
        quoteChar = ch;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          return source.slice(start, i + 1);
        }
      }
    }
    throw new Error("Unterminated JSON object in unpacked chapter script");
  }
  function parseCandidatePayload(packedScript) {
    const unpacked = unpackDeanEdwards(packedScript);
    const jsonText = extractBalancedJsonObject(unpacked);
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error("Failed to parse chapter image JSON");
    }
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Chapter image payload is not an object");
    }
    const record = parsed;
    const path = typeof record.path === "string" ? record.path : "";
    const rawFiles = Array.isArray(record.files) ? record.files : [];
    const files = rawFiles.filter((item) => typeof item === "string" && item.trim().length > 0);
    const sl = record.sl && typeof record.sl === "object" ? record.sl : {};
    const e = sl.e === void 0 || sl.e === null ? "" : String(sl.e);
    const m = sl.m === void 0 || sl.m === null ? "" : String(sl.m);
    if (!path || files.length === 0) {
      throw new Error("Chapter image payload contains no pages");
    }
    return { path, files, e, m };
  }
  function extractChapterImageData(html) {
    const candidates = [];
    const seen = /* @__PURE__ */ new Set();
    const collect = (re) => {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(html)) !== null) {
        const snippet = match[1];
        if (snippet && !seen.has(snippet)) {
          seen.add(snippet);
          candidates.push(snippet);
        }
      }
    };
    collect(WINDOW_PACKED_SCRIPT_REGEX);
    collect(EVAL_PACKED_SCRIPT_REGEX);
    collect(PACKED_SCRIPT_FALLBACK_REGEX);
    if (candidates.length === 0) {
      throw new Error("Failed to locate packed chapter image script");
    }
    let lastError;
    for (const candidate of candidates) {
      try {
        return parseCandidatePayload(candidate);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Failed to extract chapter image payload");
  }

  // src/parsers.ts
  var FALLBACK_TIMESTAMP = "2000-01-01T00:00:00Z";
  var DEFAULT_COVER_WIDTH = 210;
  var DEFAULT_COVER_HEIGHT = 280;
  var DATE_REGEX = /(\d{4})-(\d{1,2})-(\d{1,2})/;
  function parsePositiveDim(raw) {
    if (!raw) return null;
    const n = Number(raw.trim());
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
  function extractCoverDimensions(raw) {
    const w = parseStyleDim(raw.style || "", "width") ?? parsePositiveDim(raw.width || "");
    const h = parseStyleDim(raw.style || "", "height") ?? parsePositiveDim(raw.height || "");
    if (w !== null && h !== null) {
      return { width: w, height: h };
    }
    return { width: DEFAULT_COVER_WIDTH, height: DEFAULT_COVER_HEIGHT };
  }
  var COMIC_ID_REGEX = /\/comic\/(\d+)(?:\/|$)/i;
  var CHAPTER_ID_REGEX = /\/comic\/(\d+)\/(\d+)\.html/i;
  var GENRE_SLUG_REGEX = /\/list\/([a-z0-9_-]+)\/?$/i;
  function extractComicId(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return trimmed;
    const match = COMIC_ID_REGEX.exec(trimmed);
    return match ? match[1] : null;
  }
  function extractChapterId(raw) {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return trimmed;
    const match = CHAPTER_ID_REGEX.exec(trimmed);
    return match ? match[2] : null;
  }
  function extractGenreSlug(raw) {
    if (!raw) return null;
    const cleaned = raw.trim().replace(/[?#].*$/, "");
    const match = GENRE_SLUG_REGEX.exec(cleaned);
    return match ? match[1].toLowerCase() : null;
  }
  function parseDateToIso(raw) {
    if (!raw) return void 0;
    const match = DATE_REGEX.exec(raw);
    if (!match) return void 0;
    const year = Number.parseInt(match[1], 10);
    const month = Number.parseInt(match[2], 10);
    const day = Number.parseInt(match[3], 10);
    if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
      return void 0;
    }
    const mm = month < 10 ? `0${month}` : String(month);
    const dd = day < 10 ? `0${day}` : String(day);
    return `${year}-${mm}-${dd}T00:00:00Z`;
  }
  function encodePathSegmentSafe(segment) {
    return segment.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~!$&'()*+,;=:@]/g, (match) => {
      if (match.length === 3 && match.charAt(0) === "%") return match;
      return encodeURIComponent(match);
    });
  }
  function normalizeHttpsUrl(raw, stripFragment = false) {
    if (!raw) return void 0;
    let value = raw.trim();
    if (!value) return void 0;
    if (value.startsWith("//")) {
      value = `https:${value}`;
    } else if (/^http:\/\//i.test(value)) {
      value = `https://${value.slice(7)}`;
    }
    if (!/^https:\/\//i.test(value)) return void 0;
    if (stripFragment) {
      const hashIdx = value.indexOf("#");
      if (hashIdx >= 0) value = value.slice(0, hashIdx);
    }
    const withoutScheme = value.slice(8);
    const slashIdx = withoutScheme.indexOf("/");
    const queryIdx = withoutScheme.indexOf("?");
    const authorityEnd = slashIdx >= 0 && queryIdx >= 0 ? Math.min(slashIdx, queryIdx) : slashIdx >= 0 ? slashIdx : queryIdx >= 0 ? queryIdx : withoutScheme.length;
    const authority = withoutScheme.slice(0, authorityEnd);
    if (!authority || /[\s@\\]/.test(authority)) return void 0;
    const rest = withoutScheme.slice(authorityEnd);
    const qPos = rest.indexOf("?");
    const rawPath = qPos >= 0 ? rest.slice(0, qPos) : rest;
    const rawQuery = qPos >= 0 ? rest.slice(qPos + 1) : "";
    const encodedPath = rawPath.split("/").map((segment) => encodePathSegmentSafe(segment)).join("/");
    const encodedQuery = rawQuery ? `?${rawQuery.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~!$&'()*+,;=:@/?]/g, (m) => m.length === 3 && m.charAt(0) === "%" ? m : encodeURIComponent(m))}` : "";
    const finalUrl = `https://${authority}${encodedPath}${encodedQuery}`;
    if (finalUrl.length > 8192 || /[\u0000-\u001f\u007f\s]/.test(finalUrl)) {
      return void 0;
    }
    return finalUrl;
  }
  function buildChapterImageUrl(cdnBase, token) {
    const joinedPath = token.p.endsWith("/") || token.f.startsWith("/") ? `${token.p}${token.f}` : `${token.p}/${token.f}`;
    const normalizedPath = joinedPath.startsWith("/") ? joinedPath : `/${joinedPath}`;
    const queryParts = [];
    if (token.e) queryParts.push(`e=${encodeURIComponent(token.e)}`);
    if (token.m) queryParts.push(`m=${encodeURIComponent(token.m)}`);
    const query = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
    const url = normalizeHttpsUrl(`${cdnBase}${normalizedPath}${query}`, true);
    if (!url) {
      throw flare.error({
        code: "InvalidResponse",
        message: {
          key: "error.invalidResponse",
          fallback: "\u6F2B\u753B\u67DC\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u5185\u5BB9"
        }
      });
    }
    return url;
  }
  function asString(value) {
    return typeof value === "string" ? value.trim() : "";
  }
  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }
  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }
  function makeMangaTimelineItem(params) {
    const lines = [params.title];
    if (params.subtitle && params.subtitle !== params.title) {
      lines.push(params.subtitle);
    }
    const media = params.coverUrl ? [
      {
        id: `cover-${params.comicId}`,
        type: "image",
        url: params.coverUrl,
        width: params.coverWidth ?? DEFAULT_COVER_WIDTH,
        height: params.coverHeight ?? DEFAULT_COVER_HEIGHT,
        description: params.title,
        customHeaders: buildImageHeaders(params.origin)
      }
    ] : void 0;
    return {
      type: "post",
      post: {
        key: { id: params.comicId, host: params.host },
        createdAt: params.createdAt ?? FALLBACK_TIMESTAMP,
        content: { format: "plain", value: lines.join("\n") },
        url: `https://${params.host}/comic/${params.comicId}/`,
        media,
        detailType: "manga",
        showGalleryContent: true
      }
    };
  }
  async function parseCatalogListPage(html, baseUrl, origin, host, currentPage) {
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
            updateOn: { selector: "span.updateon", extract: "text" }
          }
        }
      }
    });
    const seen = /* @__PURE__ */ new Set();
    const items = [];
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
        height: asString(row.coverHeight)
      });
      const latest = asString(row.latest);
      const updateOn = asString(row.updateOn);
      const createdAt = parseDateToIso(updateOn);
      const subtitle = latest || updateOn || void 0;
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
          createdAt
        })
      );
    }
    const hasNext = doc.hasNext === true && items.length > 0;
    return hasNext ? { items, olderCursor: String(currentPage + 1), endReached: false } : { items, endReached: true };
  }
  async function parseSearchResultPage(html, baseUrl, origin, host, currentPage) {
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
            intro: { selector: "div.book-detail dd.intro", extract: "text" }
          }
        }
      }
    });
    const seen = /* @__PURE__ */ new Set();
    const items = [];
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
        height: asString(row.coverHeight)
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
          subtitle: subtitleParts.join("\n") || void 0,
          coverUrl,
          coverWidth: coverDims.width,
          coverHeight: coverDims.height,
          createdAt
        })
      );
    }
    const hasNext = doc.hasNext === true && items.length > 0;
    return hasNext ? { items, olderCursor: String(currentPage + 1), endReached: false } : { items, endReached: true };
  }
  async function parseRankPage(html, baseUrl, origin, host) {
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
            title: { selector: "a", extract: "text" }
          }
        }
      }
    });
    const seen = /* @__PURE__ */ new Set();
    const items = [];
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
          title: `${rank}. ${title}`
        })
      );
    }
    return { items, endReached: true };
  }
  function parseMangaStatus(raw) {
    if (raw.includes("\u8FDE\u8F7D\u4E2D") || raw.includes("\u9023\u8F09\u4E2D")) return "ongoing";
    if (raw.includes("\u5DF2\u5B8C\u7ED3") || raw.includes("\u5DF2\u5B8C\u7D50")) return "completed";
    return void 0;
  }
  function readRawChapterLinks(rawList) {
    const result = [];
    for (const entry of asArray(rawList)) {
      const obj = asObject(entry);
      if (!obj) continue;
      result.push({
        href: asString(obj.href),
        titleAttr: asString(obj.titleAttr),
        label: asString(obj.label)
      });
    }
    return result;
  }
  async function extractChapterGroupsFromHtml(html, baseUrl, latestChapterHref, latestChapterDate, isChapterFragment = false) {
    let headings = [];
    let sections = [];
    const latestChapterId = extractChapterId(latestChapterHref);
    try {
      const extracted = await flare.html.extract({
        html,
        baseUrl,
        spec: {
          scopedHeadings: { selector: "div.chapter h4, [id^=chapter-list-] h4", all: true, limit: 32, extract: "text" },
          fragmentHeadings: isChapterFragment ? { selector: "h4", all: true, limit: 32, extract: "text" } : { selector: "div.chapter h4", all: true, limit: 32, extract: "text" },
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
                    limit: 2e3,
                    fields: {
                      href: { extract: "attr", name: "href", absoluteUrl: true },
                      titleAttr: { extract: "attr", name: "title" },
                      label: { extract: "text" }
                    }
                  }
                }
              }
            }
          }
        }
      });
      const scoped = asArray(extracted.scopedHeadings).map((item) => asString(item)).filter((item) => item.length > 0);
      const fragment = asArray(extracted.fragmentHeadings).map((item) => asString(item)).filter((item) => item.length > 0);
      headings = scoped.length > 0 ? scoped : fragment;
      sections = asArray(extracted.sections);
    } catch {
      const flat = await flare.html.extract({
        html,
        baseUrl,
        spec: {
          links: {
            selector: "[id^=chapter-list-] li > a.status0",
            all: true,
            limit: 2e3,
            fields: {
              href: { extract: "attr", name: "href", absoluteUrl: true },
              titleAttr: { extract: "attr", name: "title" },
              label: { extract: "text" }
            }
          }
        }
      });
      const fallbackLinks = readRawChapterLinks(flat.links).reverse();
      const seenIds = /* @__PURE__ */ new Set();
      const chapters = [];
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
          uploadedAt: latestChapterId && chapterId === latestChapterId ? latestChapterDate : void 0
        });
      }
      return chapters.length > 0 ? [{ id: "group-1", title: { key: "chapterGroup.default", fallback: "\u7AE0\u8282\u5217\u8868" }, chapters }] : [];
    }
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
                    limit: 2e3,
                    fields: {
                      href: { extract: "attr", name: "href", absoluteUrl: true },
                      titleAttr: { extract: "attr", name: "title" },
                      label: { extract: "text" }
                    }
                  }
                }
              }
            }
          }
        }
      });
      sections = asArray(alt.sections);
    }
    const seenChapterIds = /* @__PURE__ */ new Set();
    const groups = [];
    let totalChapters = 0;
    for (let i = 0; i < sections.length && groups.length < 32 && totalChapters < 5e3; i += 1) {
      const sectionObj = asObject(sections[i]);
      if (!sectionObj) continue;
      const chapters = [];
      for (const rawUl of asArray(sectionObj.lists)) {
        const ulObj = asObject(rawUl);
        if (!ulObj) continue;
        const ulChapters = readRawChapterLinks(ulObj.status0Links).reverse();
        for (const link of ulChapters) {
          if (totalChapters >= 5e3) break;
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
            uploadedAt: isLatest ? latestChapterDate : void 0
          });
        }
      }
      if (chapters.length === 0) continue;
      const heading = headings[i];
      groups.push({
        id: `group-${i + 1}`,
        title: heading ? { value: heading } : {
          key: "chapterGroup.numbered",
          fallback: "\u7AE0\u8282\u5206\u7EC4 {index}",
          args: { index: i + 1 }
        },
        chapters
      });
    }
    return groups;
  }
  async function parseMangaDetailPage(html, baseUrl, origin, host, comicId, options) {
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
          selector: "span:contains(\u6F2B\u753B\u4F5C\u8005) > a, span:contains(\u6F2B\u756B\u4F5C\u8005) > a",
          all: true,
          limit: 64,
          fields: {
            name: { extract: "text" }
          }
        },
        genres: {
          selector: "span:contains(\u6F2B\u753B\u5267\u60C5) > a, span:contains(\u6F2B\u756B\u5287\u60C5) > a",
          all: true,
          limit: 64,
          fields: {
            name: { extract: "text" },
            href: { extract: "attr", name: "href" }
          }
        },
        status: { selector: "div.book-detail > ul.detail-list > li.status > span > span", extract: "text" },
        latestHref: { selector: "div.book-detail > ul.detail-list > li.status > span > a.blue", extract: "attr", name: "href" },
        statusRedTexts: {
          selector: "div.book-detail > ul.detail-list > li.status > span > span.red",
          all: true,
          limit: 8,
          extract: "text"
        },
        viewState: { selector: "#__VIEWSTATE", extract: "attr", name: "value" },
        hasErrorAudit: { selector: "#erroraudit_show", extract: "exists" }
      }
    });
    const title = asString(doc.title);
    if (!title) {
      throw flare.error({
        code: "NotFound",
        message: {
          key: "error.notFound",
          fallback: "\u672A\u627E\u5230\u5BF9\u5E94\u7684\u6F2B\u753B\u6216\u7AE0\u8282"
        }
      });
    }
    const coverUrl = normalizeHttpsUrl(asString(doc.coverSrc) || asString(doc.coverDataSrc));
    const coverDims = extractCoverDimensions({
      style: asString(doc.coverStyle),
      width: asString(doc.coverWidth),
      height: asString(doc.coverHeight)
    });
    const cover = coverUrl ? {
      id: `cover-${comicId}`,
      type: "image",
      url: coverUrl,
      width: coverDims.width,
      height: coverDims.height,
      description: title,
      customHeaders: buildImageHeaders(origin)
    } : void 0;
    const authors = Array.from(
      new Set(
        asArray(doc.authors).map((item) => asString(asObject(item)?.name)).filter((name) => name.length > 0 && !/[\u0000-\u001f\u007f]/.test(name))
      )
    ).slice(0, 64);
    const genreTags = [];
    const seenGenres = /* @__PURE__ */ new Set();
    for (const rawGenre of asArray(doc.genres)) {
      const obj = asObject(rawGenre);
      if (!obj) continue;
      const name = asString(obj.name);
      if (!name || seenGenres.has(name) || /[\u0000-\u001f\u007f]/.test(name)) continue;
      seenGenres.add(name);
      const slug = extractGenreSlug(asString(obj.href));
      genreTags.push(
        slug ? {
          name,
          target: {
            type: "timelinePage",
            pageId: "list",
            title: { value: name },
            parameters: { slug },
            display: "Grid"
          }
        } : { name }
      );
    }
    const authorTags = authors.map((name) => ({
      name,
      target: {
        type: "timelinePage",
        pageId: "search",
        title: { value: name },
        parameters: { query: name },
        display: "Grid"
      }
    }));
    const tagGroups = [];
    if (genreTags.length > 0) {
      tagGroups.push({
        id: "genres",
        title: { key: "tagGroup.genres", fallback: "\u5267\u60C5\u5206\u7C7B" },
        tags: genreTags
      });
    }
    if (authorTags.length > 0) {
      tagGroups.push({
        id: "authors",
        title: { key: "tagGroup.authors", fallback: "\u6F2B\u753B\u4F5C\u8005" },
        tags: authorTags
      });
    }
    const statusRedList = asArray(doc.statusRedTexts).map((item) => asString(item));
    const latestDate = parseDateToIso(statusRedList[statusRedList.length - 1]);
    const latestHref = asString(doc.latestHref);
    const viewState = asString(doc.viewState);
    const hasErrorAudit = doc.hasErrorAudit === true;
    let intro = asString(doc.introAll) || asString(doc.introCut);
    let chapterGroups = [];
    if (viewState) {
      if (!options.showR18) {
        const notice = "\u26A0\uFE0F \u6B64\u4F5C\u54C1\u9700\u8981\u5F00\u542F R18 \u5F00\u5173\uFF1A\u8BF7\u524D\u5F80\u300C\u8BBE\u7F6E \u2192 \u63D2\u4EF6 \u2192 \u6F2B\u753B\u67DC \u2192 \u8BBE\u7F6E\u300D\u5F00\u542F\u300C\u663E\u793A R18 \u4F5C\u54C1\u300D\u540E\u5237\u65B0\u3002";
        intro = intro ? `${notice}

${intro}` : notice;
      } else {
        let decodedChapterHtml;
        try {
          decodedChapterHtml = decompressFromBase64(viewState.replace(/\s+/g, ""));
        } catch {
          throw flare.error({
            code: "InvalidResponse",
            message: {
              key: "error.invalidResponse",
              fallback: "\u6F2B\u753B\u67DC\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u5185\u5BB9"
            }
          });
        }
        chapterGroups = await extractChapterGroupsFromHtml(decodedChapterHtml, baseUrl, latestHref, latestDate, true);
        if (chapterGroups.length === 0) {
          chapterGroups = await extractChapterGroupsFromHtml(html, baseUrl, latestHref, latestDate);
        }
      }
    } else if (hasErrorAudit && !options.showR18) {
      const notice = "\u26A0\uFE0F \u6B64\u4F5C\u54C1\u9700\u8981\u5F00\u542F R18 \u5F00\u5173\uFF1A\u8BF7\u524D\u5F80\u300C\u8BBE\u7F6E \u2192 \u63D2\u4EF6 \u2192 \u6F2B\u753B\u67DC \u2192 \u8BBE\u7F6E\u300D\u5F00\u542F\u300C\u663E\u793A R18 \u4F5C\u54C1\u300D\u540E\u5237\u65B0\u3002";
      intro = intro ? `${notice}

${intro}` : notice;
    } else {
      chapterGroups = await extractChapterGroupsFromHtml(html, baseUrl, latestHref, latestDate);
    }
    const manga = {
      key: { id: comicId, host },
      title,
      cover,
      authors: authors.length > 0 ? authors : void 0,
      status: parseMangaStatus(asString(doc.status)),
      content: intro ? { format: "plain", value: intro } : void 0,
      url: `https://${host}/comic/${comicId}/`,
      updatedAt: latestDate,
      readingDirection: options.readingDirection,
      tagGroups: tagGroups.length > 0 ? tagGroups : void 0,
      chapterGroups: chapterGroups.length > 0 ? chapterGroups : void 0,
      sourceLanguages: ["zh"]
    };
    return manga;
  }
  async function parseChapterPayloadFromHtml(html, baseUrl, options) {
    const check = await flare.html.extract({
      html,
      baseUrl,
      spec: {
        hasErrorAudit: { selector: "#erroraudit_show", extract: "exists" }
      }
    });
    if (check.hasErrorAudit === true && !options.showR18) {
      throw flare.error({
        code: "Unsupported",
        message: {
          key: "error.r18Required",
          fallback: "\u6B64\u4F5C\u54C1\u9700\u8981\u5F00\u542F R18 \u663E\u793A\u5F00\u5173\uFF0C\u8BF7\u524D\u5F80\u63D2\u4EF6\u8BBE\u7F6E\u5F00\u542F\u540E\u91CD\u8BD5"
        }
      });
    }
    try {
      return extractChapterImageData(html);
    } catch {
      if (check.hasErrorAudit === true) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.r18Blocked",
            fallback: "R18 \u4F5C\u54C1\u65E0\u6CD5\u8BBF\u95EE\uFF0C\u5F53\u524D IP \u53EF\u80FD\u88AB\u6F2B\u753B\u67DC\u5C4F\u853D\u6216\u5F00\u5173\u5C1A\u672A\u751F\u6548"
          }
        });
      }
      throw flare.error({
        code: "InvalidResponse",
        message: {
          key: "error.invalidResponse",
          fallback: "\u6F2B\u753B\u67DC\u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u9875\u9762\u5185\u5BB9"
        }
      });
    }
  }
  function encodePageToken(payload, file) {
    const token = {
      p: payload.path,
      f: file,
      e: payload.e,
      m: payload.m
    };
    return JSON.stringify(token);
  }
  function decodePageToken(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw flare.error({
        code: "Validation",
        message: {
          key: "error.invalidManga",
          fallback: "\u65E0\u6548\u7684\u6F2B\u753B\u6216\u7AE0\u8282\u6807\u8BC6"
        }
      });
    }
    const obj = parsed && typeof parsed === "object" ? parsed : null;
    if (!obj || typeof obj.p !== "string" || typeof obj.f !== "string") {
      throw flare.error({
        code: "Validation",
        message: {
          key: "error.invalidManga",
          fallback: "\u65E0\u6548\u7684\u6F2B\u753B\u6216\u7AE0\u8282\u6807\u8BC6"
        }
      });
    }
    return {
      p: obj.p,
      f: obj.f,
      e: typeof obj.e === "string" ? obj.e : "",
      m: typeof obj.m === "string" ? obj.m : ""
    };
  }
  function buildMangaPagesResponse(payload, cursorRequested = false) {
    const pages = payload.files.slice(0, 2e3).map((file, index) => ({
      id: String(index + 1),
      pageToken: encodePageToken(payload, file)
    }));
    if (pages.length === 0) {
      throw flare.error({
        code: "NotFound",
        message: {
          key: "error.notFound",
          fallback: "\u672A\u627E\u5230\u5BF9\u5E94\u7684\u6F2B\u753B\u6216\u7AE0\u8282"
        }
      });
    }
    return cursorRequested ? { pages, endReached: true } : { pages, offset: 0, totalCount: pages.length, endReached: true };
  }
  function pickCdnForAttempt(options, reason, attempt, failedUrl) {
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
  function buildPageMedia(pageId, origin, cdnBase, token) {
    const url = buildChapterImageUrl(cdnBase, token);
    const type = /\.gif(?:$|\?)/i.test(token.f) ? "gif" : "image";
    return {
      id: pageId,
      type,
      url,
      customHeaders: buildImageHeaders(origin)
    };
  }

  // src/plugin.ts
  function resolvePageNumber(page) {
    if (page.direction === "refresh") return 1;
    if (page.direction !== "older") return null;
    if (!page.cursor) return null;
    const parsed = Number.parseInt(page.cursor, 10);
    return Number.isFinite(parsed) && parsed >= 2 ? parsed : null;
  }
  function buildListUrl(origin, feed, pageNum) {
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
  async function loadSearchResults(rawQuery, page, context) {
    const query = rawQuery.trim();
    if (!query) return { items: [], endReached: true };
    const pageNum = resolvePageNumber(page);
    if (pageNum === null) return { items: [], endReached: true };
    const options = await loadPluginOptions();
    const host = hostOfOrigin(context.origin);
    if (pageNum === 1 && /(?:manhuagui|mhgui)\.com\/comic\/\d+/i.test(query)) {
      const directId = extractComicId(query);
      if (directId) {
        const detailUrl = `${context.origin}/comic/${directId}/`;
        const fetched2 = await fetchManhuaguiHtml(detailUrl, context, options);
        const detail = await parseMangaDetailPage(fetched2.html, fetched2.url, fetched2.origin, host, directId, options);
        const item = {
          type: "post",
          post: {
            key: detail.key,
            createdAt: detail.updatedAt ?? "2000-01-01T00:00:00Z",
            content: {
              format: "plain",
              value: detail.content?.value ? `${detail.title}
${detail.content.value}` : detail.title
            },
            url: detail.url,
            media: detail.cover ? [detail.cover] : void 0,
            detailType: "manga",
            showGalleryContent: true
          }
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
          return kind === "rank" ? parseRankPage(fetched.html, fetched.url, fetched.origin, host) : parseCatalogListPage(fetched.html, fetched.url, fetched.origin, host, pageNum);
        }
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
                  fallback: "\u4E0D\u652F\u6301\u7684\u9875\u9762\u7C7B\u578B\uFF1A{pageId}",
                  args: { pageId: request.pageId }
                }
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
              fallback: "\u4E0D\u652F\u6301\u7684\u9875\u9762\u7C7B\u578B\uFF1A{pageId}",
              args: { pageId: request.pageId }
            }
          });
        }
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
                fallback: "\u4E0D\u652F\u6301\u7684\u9875\u9762\u7C7B\u578B\uFF1A{pageId}",
                args: { pageId: request.tabId }
              }
            });
          }
          return loadSearchResults(request.query, request.page, context);
        }
      },
      manga: {
        async detail(request, context) {
          const comicId = extractComicId(request.key.id);
          if (!comicId) {
            throw flare.error({
              code: "Validation",
              message: {
                key: "error.invalidManga",
                fallback: "\u65E0\u6548\u7684\u6F2B\u753B\u6216\u7AE0\u8282\u6807\u8BC6"
              }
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
                fallback: "\u65E0\u6548\u7684\u6F2B\u753B\u6216\u7AE0\u8282\u6807\u8BC6"
              }
            });
          }
          const options = await loadPluginOptions();
          const chapterUrl = `${context.origin}/comic/${comicId}/${chapterId}.html`;
          const fetched = await fetchManhuaguiHtml(chapterUrl, context, options, `${context.origin}/comic/${comicId}/`);
          const payload = await parseChapterPayloadFromHtml(fetched.html, fetched.url, options);
          return buildMangaPagesResponse(payload, request.cursor !== void 0);
        },
        async pageImage(request, context) {
          const options = await loadPluginOptions();
          const attempt = request.attempt ?? 0;
          const cdnBase = pickCdnForAttempt(options, request.reason, attempt, request.failedUrl);
          let token = decodePageToken(request.pageToken);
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
                m: refreshed.m
              };
            }
          }
          return buildPageMedia(request.pageId, context.origin, cdnBase, token);
        }
      }
    }
  });
})();
