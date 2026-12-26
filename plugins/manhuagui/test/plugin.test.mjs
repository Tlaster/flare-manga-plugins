import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function readJson(relPath) {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
}

/**
 * Minimal real HTML/CSS extractor for unit tests using regex-free structured DOM parser
 * tailored to the exact CSS selectors used by the Manhuagui plugin.
 */
function parseHtmlAttributes(attrText) {
  const attrs = Object.create(null);
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[name] = decodeHtmlEntities(val);
  }
  return attrs;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function parseMiniDom(html) {
  const root = { tag: "#root", attrs: Object.create(null), children: [], parent: null, text: "" };
  const stack = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/([A-Za-z][A-Za-z0-9]*)\s*>|<([A-Za-z][A-Za-z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const parent = stack[stack.length - 1];
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      const closing = m[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === closing) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (m[2]) {
      const tag = m[2].toLowerCase();
      const node = {
        tag,
        attrs: parseHtmlAttributes(m[3] || ""),
        children: [],
        parent,
        text: "",
      };
      parent.children.push(node);
      if (!m[4] && !VOID_TAGS.has(tag)) {
        stack.push(node);
      }
      continue;
    }
    if (m[5]) {
      parent.children.push({ tag: "#text", attrs: Object.create(null), children: [], parent, text: decodeHtmlEntities(m[5]) });
    }
  }
  return root;
}

function nodeText(node) {
  if (node.tag === "#text") return node.text;
  return node.children.map(nodeText).join("").replace(/\s+/g, " ").trim();
}

function matchesSimpleSelector(node, sel) {
  if (node.tag === "#text" || node.tag === "#root") return false;
  let rest = sel.trim();

  // :contains(...)
  const containsRe = /:contains\(([^)]+)\)/g;
  let cm;
  while ((cm = containsRe.exec(rest)) !== null) {
    const needle = cm[1].replace(/^['"]|['"]$/g, "");
    if (!nodeText(node).includes(needle)) return false;
  }
  rest = rest.replace(/:contains\([^)]+\)/g, "");

  // [attr^=val] or [attr=val]
  const attrRe = /\[([a-zA-Z0-9_-]+)(\^=|=)([^\]]+)\]/g;
  let am;
  while ((am = attrRe.exec(rest)) !== null) {
    const attrName = am[1].toLowerCase();
    const op = am[2];
    const expected = am[3].replace(/^['"]|['"]$/g, "");
    const actual = node.attrs[attrName];
    if (actual === undefined) return false;
    if (op === "^=" && !actual.startsWith(expected)) return false;
    if (op === "=" && actual !== expected) return false;
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");

  // #id
  const idMatch = /#([A-Za-z0-9_-]+)/.exec(rest);
  if (idMatch) {
    if (node.attrs.id !== idMatch[1]) return false;
    rest = rest.replace(/#[A-Za-z0-9_-]+/, "");
  }

  // .class
  const classes = [];
  rest = rest.replace(/\.([A-Za-z0-9_-]+)/g, (_, cls) => {
    classes.push(cls);
    return "";
  });
  if (classes.length > 0) {
    const nodeClasses = (node.attrs.class || "").split(/\s+/).filter(Boolean);
    for (const cls of classes) {
      if (!nodeClasses.includes(cls)) return false;
    }
  }

  // tag
  const tag = rest.trim().toLowerCase();
  if (tag && tag !== "*" && node.tag !== tag) return false;
  return true;
}

function tokenizeComplexSelector(selector) {
  const parts = [];
  let i = 0;
  let current = "";
  let paren = 0;
  let bracket = 0;
  const s = selector.trim();
  while (i < s.length) {
    const ch = s[i];
    if (ch === "(") paren += 1;
    else if (ch === ")") paren -= 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "]") bracket -= 1;

    if (paren === 0 && bracket === 0 && (ch === ">" || ch === "+")) {
      if (current.trim()) parts.push({ type: "simple", value: current.trim() });
      parts.push({ type: "comb", value: ch });
      current = "";
      i += 1;
      continue;
    }
    if (paren === 0 && bracket === 0 && /\s/.test(ch)) {
      if (current.trim()) {
        parts.push({ type: "simple", value: current.trim() });
        current = "";
      }
      while (i < s.length && /\s/.test(s[i])) i += 1;
      if (i < s.length && s[i] !== ">" && s[i] !== "+" && parts.length > 0 && parts[parts.length - 1].type !== "comb") {
        parts.push({ type: "comb", value: " " });
      }
      continue;
    }
    current += ch;
    i += 1;
  }
  if (current.trim()) parts.push({ type: "simple", value: current.trim() });
  return parts;
}

function prevElementSibling(node) {
  if (!node.parent) return null;
  const siblings = node.parent.children;
  const idx = siblings.indexOf(node);
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (siblings[i].tag !== "#text") return siblings[i];
  }
  return null;
}

function matchesSelectorTokens(node, tokens, idx, boundaryRoot) {
  if (!matchesSimpleSelector(node, tokens[idx].value)) return false;
  if (idx === 0) return true;
  const comb = tokens[idx - 1].value;
  if (comb === ">") {
    return Boolean(node.parent && node.parent !== boundaryRoot && matchesSelectorTokens(node.parent, tokens, idx - 2, boundaryRoot));
  }
  if (comb === "+") {
    const prev = prevElementSibling(node);
    return Boolean(prev && matchesSelectorTokens(prev, tokens, idx - 2, boundaryRoot));
  }
  // descendant
  let ancestor = node.parent;
  while (ancestor && ancestor !== boundaryRoot) {
    if (matchesSelectorTokens(ancestor, tokens, idx - 2, boundaryRoot)) return true;
    ancestor = ancestor.parent;
  }
  return false;
}

function querySelectorAll(root, selectorList) {
  const selectors = selectorList.split(",").map((s) => tokenizeComplexSelector(s)).filter((t) => t.length > 0);
  const results = [];
  const seen = new Set();

  function walk(node) {
    for (const child of node.children) {
      if (child.tag === "#text") continue;
      for (const tokens of selectors) {
        if (matchesSelectorTokens(child, tokens, tokens.length - 1, root)) {
          if (!seen.has(child)) {
            seen.add(child);
            results.push(child);
          }
          break;
        }
      }
      walk(child);
    }
  }
  walk(root);
  return results;
}

function resolveAbsUrl(raw, baseUrl) {
  if (!raw || !raw.trim()) return null;
  try {
    const resolved = new URL(raw.trim(), baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function runMockHtmlExtract(request) {
  const dom = parseMiniDom(request.html);
  const baseUrl = request.baseUrl;

  function evalSpecMap(rootNode, specMap) {
    const out = {};
    for (const [key, spec] of Object.entries(specMap)) {
      out[key] = evalSpecNode(rootNode, spec);
    }
    return out;
  }

  function evalMatched(node, spec) {
    if (spec.fields) return evalSpecMap(node, spec.fields);
    switch (spec.extract) {
      case "text":
        return nodeText(node);
      case "ownText":
        return node.children.filter((c) => c.tag === "#text").map((c) => c.text).join("").trim();
      case "attr": {
        const val = node.attrs[spec.name.toLowerCase()];
        if (val === undefined) return null;
        if (!spec.absoluteUrl) return val;
        return resolveAbsUrl(val, baseUrl);
      }
      case "exists":
        return true;
      default:
        return null;
    }
  }

  function evalSpecNode(rootNode, spec) {
    if (spec.all) {
      const limit = spec.limit ?? 500;
      const matched = querySelectorAll(rootNode, spec.selector).slice(0, limit);
      return matched.map((el) => evalMatched(el, spec));
    }
    const target = spec.selector ? querySelectorAll(rootNode, spec.selector)[0] ?? null : rootNode;
    if (!target) return spec.extract === "exists" ? false : null;
    return evalMatched(target, spec);
  }

  return evalSpecMap(dom, request.spec);
}

function createPluginHarness(httpHandler, initialStorage = {}) {
  const scriptSource = readFileSync(join(ROOT, "plugin.js"), "utf8");
  const storageNamespaces = Object.create(null);
  for (const [ns, values] of Object.entries(initialStorage)) {
    storageNamespaces[ns] = { values: structuredClone(values), revision: "rev-1" };
  }
  let revCounter = 2;
  let hostCalledDuringInit = false;
  let initialized = false;
  let registered = null;
  const httpLog = [];

  const flare = Object.freeze({
    storage: Object.freeze({
      open(namespace) {
        if (!initialized) hostCalledDuringInit = true;
        return Object.freeze({
          async read(keys) {
            const ns = storageNamespaces[namespace] ?? { values: {}, revision: "rev-0" };
            if (!keys) return { values: structuredClone(ns.values), revision: ns.revision };
            const picked = {};
            for (const key of keys) {
              if (Object.prototype.hasOwnProperty.call(ns.values, key)) {
                picked[key] = structuredClone(ns.values[key]);
              }
            }
            return { values: picked, revision: ns.revision };
          },
          async write(changes) {
            const ns = storageNamespaces[namespace] ?? { values: {}, revision: "rev-0" };
            if (changes.set) Object.assign(ns.values, structuredClone(changes.set));
            if (changes.remove) {
              for (const k of changes.remove) delete ns.values[k];
            }
            ns.revision = `rev-${revCounter++}`;
            storageNamespaces[namespace] = ns;
            return { revision: ns.revision };
          },
        });
      },
    }),
    http: Object.freeze({
      async request(req) {
        if (!initialized) hostCalledDuringInit = true;
        httpLog.push(structuredClone(req));
        return httpHandler(req);
      },
    }),
    html: Object.freeze({
      async extract(req) {
        if (!initialized) hostCalledDuringInit = true;
        return runMockHtmlExtract(req);
      },
      async query(req) {
        if (!initialized) hostCalledDuringInit = true;
        const result = runMockHtmlExtract({
          html: req.html,
          baseUrl: req.baseUrl,
          spec: { items: { selector: req.selector, all: true, limit: req.limit, fields: req.fields } },
        });
        return result.items;
      },
      async decodeEntities(value) {
        if (!initialized) hostCalledDuringInit = true;
        return decodeHtmlEntities(value);
      },
    }),
    crypto: Object.freeze({
      async randomHex() { throw new Error("unexpected"); },
      async uuid() { throw new Error("unexpected"); },
      async sha256() { throw new Error("unexpected"); },
      async md5() { throw new Error("unexpected"); },
    }),
    locale: Object.freeze({
      async current() { return "zh-CN"; },
    }),
    error(value) {
      const err = new Error(value?.message?.fallback || value?.message?.value || value?.code || "PluginError");
      err.__flarePluginError = value;
      return err;
    },
  });

  const sandbox = {
    flare,
    defineFlareSocialPlugin(definition) {
      assert.equal(registered, null, "defineFlareSocialPlugin must be called exactly once");
      registered = definition;
    },
  };

  vm.runInNewContext(scriptSource, sandbox, { filename: "plugin.js" });
  initialized = true;

  const context = Object.freeze({
    pluginId: "moe.tlaster.manhuagui",
    platformId: "Manhuagui",
    packageHash: "a".repeat(64),
    scope: "guest",
    origin: "https://www.manhuagui.com",
    locale: "zh-CN",
    approvedOrigins: [
      "https://www.manhuagui.com",
      "https://tw.manhuagui.com",
      "https://www.mhgui.com",
      "https://tw.mhgui.com",
    ],
    credentialAvailable: false,
    assetHandles: [],
  });

  return { registered, context, httpLog, hostCalledDuringInit };
}

async function importTsModule(relPath) {
  const result = await build({
    entryPoints: [join(ROOT, relPath)],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2020",
    write: false,
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

test("manifest, locales, icon, settings, and built script obey Flare API v2 contract", () => {
  const manifest = readJson("manifest.json");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.apiVersion, 2);
  assert.equal(manifest.id, "moe.tlaster.manhuagui");
  assert.equal(manifest.platform.id, "Manhuagui");
  assert.equal(manifest.platform.guest.enabled, true);
  assert.equal(manifest.platform.guest.origin, "https://www.manhuagui.com");
  assert.equal(manifest.platform.allowCustomOrigin, false);
  assert.equal(manifest.platform.showGalleryContent, true);
  assert.equal(manifest.permissions.mediaNetwork, true);
  assert.equal(manifest.settings.entry, "settings/index.html");
  assert.equal(manifest.settings.bridgeVersion, 1);

  // Check recommended origins include guest origin
  assert.ok(
    manifest.platform.recommendedOrigins.some((o) => o.origin === manifest.platform.guest.origin),
    "guest.origin must appear in recommendedOrigins when allowCustomOrigin is false",
  );

  // Check locale catalogs contain all manifest keys
  const zhCN = readJson("locales/zh-CN.json");
  const zhTW = readJson("locales/zh-TW.json");
  const en = readJson("locales/en.json");

  function collectKeys(obj, keys = new Set()) {
    if (!obj || typeof obj !== "object") return keys;
    if (Array.isArray(obj)) {
      for (const item of obj) collectKeys(item, keys);
      return keys;
    }
    if (typeof obj.key === "string" && typeof obj.fallback === "string") {
      keys.add(obj.key);
    }
    for (const val of Object.values(obj)) collectKeys(val, keys);
    return keys;
  }

  for (const key of collectKeys(manifest)) {
    assert.ok(typeof zhCN[key] === "string" && zhCN[key].length > 0, `Missing zh-CN key: ${key}`);
    assert.ok(typeof zhTW[key] === "string" && zhTW[key].length > 0, `Missing zh-TW key: ${key}`);
    assert.ok(typeof en[key] === "string" && en[key].length > 0, `Missing en key: ${key}`);
  }

  // Verify PNG magic header and dimensions (256x256)
  const iconBytes = readFileSync(join(ROOT, "assets/icon.png"));
  assert.deepEqual(Array.from(iconBytes.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(iconBytes.readUInt32BE(16), 256);
  assert.equal(iconBytes.readUInt32BE(20), 256);

  // Verify settings files exist and contain no inline scripts or remote URLs
  for (const rel of ["settings/index.html", "settings/style.css", "settings/settings.mjs", "settings/sdk.mjs"]) {
    assert.ok(existsSync(join(ROOT, rel)), `Missing ${rel}`);
  }
  const settingsHtml = readFileSync(join(ROOT, "settings/index.html"), "utf8");
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(settingsHtml), "Inline scripts are forbidden in settings HTML");
  assert.ok(!/https?:\/\//i.test(settingsHtml), "Remote URLs must not be loaded from settings HTML");

  // Verify built plugin.js has no dynamic import, eval, or Function constructor calls
  const builtJs = readFileSync(join(ROOT, "plugin.js"), "utf8");
  assert.ok(!/\bimport\s*\(/.test(builtJs), "Dynamic import() is forbidden");
  assert.ok(!/\beval\s*\(/.test(builtJs), "eval() is forbidden");
  assert.ok(!/\bnew\s+Function\s*\(/.test(builtJs), "new Function() is forbidden");

  // Verify registration matches all manifest-declared capabilities with zero init Host calls
  const { registered, hostCalledDuringInit } = createPluginHarness(async () => ({ status: 200, headers: {}, body: "" }));
  assert.equal(hostCalledDuringInit, false);
  assert.equal(typeof registered.capabilities.timeline.page, "function");
  assert.equal(typeof registered.capabilities.timelinePage.load, "function");
  assert.equal(typeof registered.capabilities.search.posts, "function");
  assert.equal(typeof registered.capabilities.search.discoverPosts, "function");
  assert.equal(typeof registered.capabilities.search.searchPage, "function");
  assert.equal(typeof registered.capabilities.manga.detail, "function");
  assert.equal(typeof registered.capabilities.manga.pages, "function");
  assert.equal(typeof registered.capabilities.manga.pageImage, "function");
});

test("LZString round-trips Chinese HTML and Unpacker extracts Manhuagui SMH.imgData", async () => {
  const lz = await importTsModule("src/lzstring.ts");
  const unpacker = await importTsModule("src/unpacker.ts");

  const sampleChapterHtml = `<h4><span>单话</span></h4><div id="chapter-list-0" class="chapter-list"><ul><li><a href="/comic/1234/9002.html" title="第2话" class="status0">第2话</a></li><li><a href="/comic/1234/9001.html" title="第1话" class="status0">第1话</a></li></ul></div>`;
  const compressed = lz.compressToBase64(sampleChapterHtml);
  assert.equal(lz.decompressFromBase64(compressed), sampleChapterHtml);

  // Build a realistic Manhuagui packed script using LZString base64 dictionary (`splic`).
  // Note: index 14 ('e') and 22 ('m') stay empty when 'e' and 'm' appear as literal JSON keys.
  const dict = [
    "SMH", "imgData", "bid", "bname", "cid", "cname", "files", "path", "sl",
    "ps1", "海贼王", "第01话", "001.jpg.webp", "002.jpg.webp", "", "1766670000", "token_abc123", "preInit",
  ].join("|");
  const dictB64 = lz.compressToBase64(dict);
  const packedPayload =
    `0.1({"2":1234,"3":"It\\'s a","4":5678,"5":"b","7":"/9/a/b/","6":["c","d"],"8":{"e":f,"m":"g"}}).h();`;
  const chapterHtml = `<!doctype html><html><body><script type="text/javascript">window["\\x65\\x76\\x61\\x6c"](function(p,a,c,k,e,d){e=function(c){return c};return p;}('${packedPayload}',62,18,'${dictB64}'['\\x73\\x70\\x6c\\x69\\x63']('\\x7c'),0,{}))</script></body></html>`;

  const extracted = unpacker.extractChapterImageData(chapterHtml);
  assert.equal(extracted.path, "/ps1/海贼王/第01话/");
  assert.deepEqual(extracted.files, ["001.jpg.webp", "002.jpg.webp"]);
  assert.equal(extracted.e, "1766670000");
  assert.equal(extracted.m, "token_abc123");
});

test("timeline.page, timelinePage.load, and searchPage parse catalog, rank, search, and URL lookup", async () => {
  const listHtml = `
    <html><body>
      <ul id="contList">
        <li>
          <a class="bcover" href="/comic/1001/" title="海贼王">
            <img data-src="//cf.hamreus.com/cpic/b/1001.jpg" />
            <span class="tt">更新至第1120话</span>
          </a>
          <p class="ell"><a href="/comic/1001/">海贼王</a></p>
          <span class="updateon">更新于：2026-12-20</span>
        </li>
        <li>
          <a class="bcover" href="/comic/1002/" title="名侦探柯南">
            <img src="http://cf.hamreus.com/cpic/b/1002.jpg" />
            <span class="tt">更新至第1130话</span>
          </a>
          <span class="updateon">更新于：2026-12-19</span>
        </li>
      </ul>
      <div class="pager"><span class="current">1</span><a href="/list/view_p2.html">2</a></div>
    </body></html>
  `;

  const rankHtml = `
    <html><body>
      <table>
        <tr><td class="rank-title"><a href="/comic/1001/">海贼王</a></td></tr>
        <tr><td class="rank-title"><a href="/comic/2002/">电锯人</a></td></tr>
      </table>
    </body></html>
  `;

  const searchHtml = `
    <html><body>
      <div class="book-result">
        <ul>
          <li>
            <div class="book-cover">
              <a class="bcover" href="/comic/1001/" title="海贼王">
                <img src="//cf.hamreus.com/cpic/b/1001.jpg" />
                <span class="tt">第1120话</span>
              </a>
            </div>
            <div class="book-detail">
              <dl><dt><a href="/comic/1001/" title="海贼王">海贼王</a></dt></dl>
              <dd class="status">连载中 2026-12-20</dd>
              <dd class="intro">大海贼时代的故事。</dd>
            </div>
          </li>
        </ul>
      </div>
    </body></html>
  `;

  const { registered, context, httpLog } = createPluginHarness(async (req) => {
    if (req.url.includes("/list/view_p1.html") || req.url.includes("/list/rexue/view_p1.html")) {
      return { status: 200, url: req.url, headers: {}, body: listHtml };
    }
    if (req.url.includes("/rank/week.html")) {
      return { status: 200, url: req.url, headers: {}, body: rankHtml };
    }
    if (req.url.includes("/s/")) {
      return { status: 200, url: req.url, headers: {}, body: searchHtml };
    }
    return { status: 404, url: req.url, headers: {}, body: "Not Found" };
  });

  // 1. Popular catalog timeline (Grid)
  const popular = await registered.capabilities.timeline.page(
    { timelineId: "popular", page: { direction: "refresh", limit: 20, parameters: {} }, parameters: { feed: "view" } },
    context,
  );
  assert.equal(popular.items.length, 2);
  assert.equal(popular.endReached, false);
  assert.equal(popular.olderCursor, "2");
  assert.equal(popular.items[0].post.key.id, "1001");
  assert.equal(popular.items[0].post.detailType, "manga");
  assert.equal(popular.items[0].post.showGalleryContent, true);
  assert.equal(popular.items[0].post.createdAt, "2026-12-20T00:00:00Z");
  assert.equal(popular.items[0].post.media[0].url, "https://cf.hamreus.com/cpic/b/1001.jpg");
  assert.equal(popular.items[0].post.media[0].customHeaders.Referer, "https://www.manhuagui.com/");
  // http:// cover must be upgraded to https://
  assert.equal(popular.items[1].post.media[0].url, "https://cf.hamreus.com/cpic/b/1002.jpg");
  // Required Accept-Language header sent
  assert.ok(httpLog[0].headers["Accept-Language"].includes("zh-CN"));

  // 2. Rank timeline
  const rank = await registered.capabilities.timeline.page(
    { timelineId: "rank_week", page: { direction: "refresh", limit: 20, parameters: {} }, parameters: { feed: "rank_week" } },
    context,
  );
  assert.equal(rank.items.length, 2);
  assert.equal(rank.endReached, true);
  assert.equal(rank.items[0].post.content.value, "1. 海贼王");

  // 3. Genre timelinePage
  const genrePage = await registered.capabilities.timelinePage.load(
    { pageId: "list", page: { direction: "refresh", limit: 20, parameters: { slug: "rexue" } } },
    context,
  );
  assert.equal(genrePage.items.length, 2);

  // 4. API v2 searchPage + legacy search.posts + discoverPosts
  const search = await registered.capabilities.search.searchPage(
    { query: "海贼王", tabId: "comics", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(search.items.length, 1);
  assert.equal(search.items[0].post.key.id, "1001");
  assert.equal(search.endReached, true);

  const legacySearch = await registered.capabilities.search.posts(
    { query: "海贼王", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(legacySearch.items.length, 1);

  const discover = await registered.capabilities.search.discoverPosts(
    { query: "", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(discover.items.length, 2);

  // 5. Direct comic URL pasted in search box
  const urlHarness = createPluginHarness(async (req) => ({
    status: 200,
    url: req.url,
    headers: {},
    body: `<html><body><div class="book-title"><h1>直链漫画</h1></div><p class="hcover"><img src="//cf.hamreus.com/cpic/b/777.jpg" /></p><div id="intro-all">直链简介</div></body></html>`,
  }));
  const direct = await urlHarness.registered.capabilities.search.searchPage(
    { query: "https://tw.mhgui.com/comic/777/", tabId: "comics", page: { direction: "refresh", limit: 20, parameters: {} } },
    urlHarness.context,
  );
  assert.equal(direct.items.length, 1);
  assert.equal(direct.items[0].post.key.id, "777");
  assert.ok(direct.items[0].post.content.value.includes("直链漫画"));
});

test("manga.detail handles chapter ordering, groups, tags, and R18 __VIEWSTATE toggle", async () => {
  const lz = await importTsModule("src/lzstring.ts");

  const normalDetailHtml = `
    <html><body>
      <h4>无关侧栏标题</h4>
      <div class="book-title"><h1>测试漫画</h1></div>
      <p class="hcover"><img src="//cf.hamreus.com/cpic/b/555.jpg" /></p>
      <div class="book-detail">
        <ul class="detail-list">
          <li><span>漫画作者：<a href="/author/1/">尾田荣一郎</a></span></li>
          <li><span>漫画剧情：<a href="/list/rexue/">热血</a><a href="/list/maoxian/">冒险</a></span></li>
          <li class="status">
            <span>状态：<span>连载中</span> 最新：<a class="blue" href="/comic/555/204.html">第4话</a> <span class="red">2026-12-21</span></span>
          </li>
        </ul>
      </div>
      <div id="intro-all">这是一部测试漫画简介。</div>
      <div class="chapter">
        <h4><span>单话</span></h4>
        <div id="chapter-list-0" class="chapter-list">
          <ul>
            <li><a href="/comic/555/202.html" title="第2话" class="status0">第2话</a></li>
            <li><a href="/comic/555/201.html" title="第1话" class="status0">第1话</a></li>
          </ul>
          <ul>
            <li><a href="/comic/555/204.html" title="第4话" class="status0">第4话</a></li>
            <li><a href="/comic/555/203.html" title="第3话" class="status0">第3话</a></li>
          </ul>
        </div>
        <h4><span>番外</span></h4>
        <div id="chapter-list-1" class="chapter-list">
          <ul>
            <li><a href="/comic/555/301.html" title="番外篇" class="status0">番外篇</a></li>
          </ul>
        </div>
      </div>
    </body></html>
  `;

  const hiddenFragment = `
    <h4><span>单行本</span></h4>
    <div id="chapter-list-0" class="chapter-list">
      <ul>
        <li><a href="/comic/666/802.html" title="第02卷" class="status0">第02卷</a></li>
        <li><a href="/comic/666/801.html" title="第01卷" class="status0">第01卷</a></li>
      </ul>
    </div>
  `;
  const r18DetailHtml = `
    <html><body>
      <div class="book-title"><h1>限制级测试</h1></div>
      <div class="book-detail"><ul class="detail-list"><li class="status"><span><span>已完结</span></span></li></ul></div>
      <div id="intro-all">原简介</div>
      <div id="erroraudit_show"></div>
      <input id="__VIEWSTATE" value="${lz.compressToBase64(hiddenFragment)}" />
    </body></html>
  `;

  // Normal comic detail
  const h1 = createPluginHarness(async (req) => ({
    status: 200,
    url: req.url,
    headers: {},
    body: req.url.includes("/comic/555/") ? normalDetailHtml : r18DetailHtml,
  }));

  const detail = JSON.parse(
    JSON.stringify(
      await h1.registered.capabilities.manga.detail(
        { key: { id: "555", host: "www.manhuagui.com" } },
        h1.context,
      ),
    ),
  );
  assert.equal(detail.title, "测试漫画");
  assert.equal(detail.status, "ongoing");
  assert.equal(detail.readingDirection, "rtl");
  assert.deepEqual(detail.authors, ["尾田荣一郎"]);
  assert.equal(detail.tagGroups.length, 2);
  assert.equal(detail.tagGroups[0].tags[0].target.pageId, "list");
  assert.equal(detail.tagGroups[0].tags[0].target.display, "Grid");
  assert.equal(detail.tagGroups[0].tags[0].target.parameters.slug, "rexue");
  assert.equal(detail.tagGroups[1].tags[0].target.pageId, "search");
  assert.equal(detail.tagGroups[1].tags[0].target.display, "Grid");
  assert.equal(detail.chapterGroups.length, 2);
  assert.equal(detail.chapterGroups[0].title.value, "单话");
  // Ascending reading order: 201 -> 202 -> 203 -> 204
  assert.deepEqual(
    detail.chapterGroups[0].chapters.map((c) => c.id),
    ["201", "202", "203", "204"],
  );
  assert.equal(detail.chapterGroups[0].chapters[3].uploadedAt, "2026-12-21T00:00:00Z");
  assert.equal(detail.chapterGroups[1].title.value, "番外");
  assert.deepEqual(detail.chapterGroups[1].chapters.map((c) => c.id), ["301"]);

  // R18 comic when showR18=false: shows notice, no hidden chapters decoded, no isAdult cookie
  const r18Off = await h1.registered.capabilities.manga.detail(
    { key: { id: "666", host: "www.manhuagui.com" } },
    h1.context,
  );
  assert.equal(r18Off.status, "completed");
  assert.equal(r18Off.chapterGroups, undefined);
  assert.ok(r18Off.content.value.includes("R18"));
  assert.equal(h1.httpLog[1].cookies, undefined);

  // R18 comic when showR18=true: sends isAdult=1 cookie & decodes __VIEWSTATE
  const h2 = createPluginHarness(
    async (req) => ({ status: 200, url: req.url, headers: {}, body: r18DetailHtml }),
    { options: { showR18: true, imageCdn: "cf", readingDirection: "webtoon" } },
  );
  const r18On = JSON.parse(
    JSON.stringify(
      await h2.registered.capabilities.manga.detail(
        { key: { id: "666", host: "www.manhuagui.com" } },
        h2.context,
      ),
    ),
  );
  assert.deepEqual(h2.httpLog[0].cookies, [{ name: "isAdult", value: "1" }]);
  assert.equal(r18On.readingDirection, "webtoon");
  assert.equal(r18On.chapterGroups.length, 1);
  assert.equal(r18On.chapterGroups[0].title.value, "单行本");
  assert.deepEqual(r18On.chapterGroups[0].chapters.map((c) => c.id), ["801", "802"]);
});

test("manga.pages and manga.pageImage handle CDN failover, signature refresh, and redirect/error codes", async () => {
  const lz = await importTsModule("src/lzstring.ts");

  function makeChapterHtml(sigM, expE) {
    const dict = [
      "SMH", "imgData", "files", "path", "sl", "ps1", "测试 漫画", "01.jpg.webp", "02.gif", expE, sigM, "preInit",
    ].join("|");
    const b64 = lz.compressToBase64(dict);
    const payload = `0.1({"3":"/5/6/","2":["7","8"],"4":{"e":9,"m":"a"}}).b();`;
    return `<html><body><script>window["\\x65\\x76\\x61\\x6c"](function(p,a,c,k,e,d){return p;}('${payload}',62,12,'${b64}'['\\x73\\x70\\x6c\\x69\\x63']('\\x7c'),0,{}))</script></body></html>`;
  }

  let fetchCount = 0;
  const { registered, context, httpLog } = createPluginHarness(async (req) => {
    if (req.url === "https://www.manhuagui.com/comic/999/101.html") {
      // Simulate cross-mirror 302 redirect on first hop
      return {
        status: 302,
        url: req.url,
        redirectUrl: "https://tw.manhuagui.com/comic/999/101.html",
        headers: { location: ["https://tw.manhuagui.com/comic/999/101.html"] },
        body: "",
      };
    }
    if (req.url === "https://tw.manhuagui.com/comic/999/101.html") {
      fetchCount += 1;
      const body = fetchCount === 1 ? makeChapterHtml("sig_old", "1700000001") : makeChapterHtml("sig_new", "1700009999");
      return { status: 200, url: req.url, headers: {}, body };
    }
    if (req.url.includes("/comic/429/")) {
      return { status: 429, url: req.url, headers: { "retry-after": ["30"] }, body: "Too Many Requests" };
    }
    return { status: 404, url: req.url, headers: {}, body: "" };
  });

  // 1. Load chapter pages (follows redirect to tw.manhuagui.com)
  const pagesRes = await registered.capabilities.manga.pages(
    { key: { id: "999", host: "www.manhuagui.com" }, chapterId: "101" },
    context,
  );
  assert.equal(pagesRes.pages.length, 2);
  assert.equal(pagesRes.totalCount, 2);
  assert.equal(pagesRes.endReached, true);
  assert.equal(fetchCount, 1);

  // 2. Initial pageImage -> primary CDN i.hamreus.com, 0 extra HTTP requests, properly percent-encoded Chinese + space
  const requestsBefore = httpLog.length;
  const img1 = await registered.capabilities.manga.pageImage(
    {
      key: { id: "999", host: "www.manhuagui.com" },
      chapterId: "101",
      pageId: "1",
      pageToken: pagesRes.pages[0].pageToken,
      attempt: 0,
      reason: "initial",
    },
    context,
  );
  assert.equal(httpLog.length, requestsBefore);
  assert.equal(img1.type, "image");
  assert.equal(img1.url, "https://i.hamreus.com/ps1/%E6%B5%8B%E8%AF%95%20%E6%BC%AB%E7%94%BB/01.jpg.webp?e=1700000001&m=sig_old");
  assert.equal(img1.customHeaders.Referer, "https://www.manhuagui.com/");

  // GIF page detection
  const imgGif = await registered.capabilities.manga.pageImage(
    {
      key: { id: "999", host: "www.manhuagui.com" },
      chapterId: "101",
      pageId: "2",
      pageToken: pagesRes.pages[1].pageToken,
      attempt: 0,
      reason: "initial",
    },
    context,
  );
  assert.equal(imgGif.type, "gif");

  // 3. First imageLoadFailed -> instant CDN failover to cf.hamreus.com with 0 extra HTTP calls
  const imgFailover = await registered.capabilities.manga.pageImage(
    {
      key: { id: "999", host: "www.manhuagui.com" },
      chapterId: "101",
      pageId: "1",
      pageToken: pagesRes.pages[0].pageToken,
      attempt: 1,
      reason: "imageLoadFailed",
      failedUrl: img1.url,
    },
    context,
  );
  assert.equal(httpLog.length, requestsBefore);
  assert.ok(imgFailover.url.startsWith("https://cf.hamreus.com/"));
  assert.ok(imgFailover.url.includes("m=sig_old"));

  // 4. Second imageLoadFailed -> re-fetches chapter HTML to refresh expired sl signature!
  const imgRefreshed = await registered.capabilities.manga.pageImage(
    {
      key: { id: "999", host: "www.manhuagui.com" },
      chapterId: "101",
      pageId: "1",
      pageToken: pagesRes.pages[0].pageToken,
      attempt: 2,
      reason: "imageLoadFailed",
      failedUrl: imgFailover.url,
    },
    context,
  );
  assert.equal(fetchCount, 2);
  assert.ok(imgRefreshed.url.startsWith("https://i.hamreus.com/"));
  assert.ok(imgRefreshed.url.includes("e=1700009999&m=sig_new"));

  // 5. Typed 429 rate-limit error
  await assert.rejects(
    () => registered.capabilities.manga.detail({ key: { id: "429", host: "www.manhuagui.com" } }, context),
    (err) => err.__flarePluginError?.code === "RateLimited" && err.__flarePluginError?.retryAfterSeconds === 30,
  );

  // 6. R18 chapter gate (#erroraudit_show) maps to typed Unsupported (when off) or Remote (when on)
  const gateHtml = `<html><body><div id="erroraudit_show">R18 gate</div></body></html>`;
  const gateOff = createPluginHarness(async (req) => ({ status: 200, url: req.url, headers: {}, body: gateHtml }));
  await assert.rejects(
    () => gateOff.registered.capabilities.manga.pages({ key: { id: "666", host: "www.manhuagui.com" }, chapterId: "801" }, gateOff.context),
    (err) => err.__flarePluginError?.code === "Unsupported",
  );
  const gateOn = createPluginHarness(
    async (req) => ({ status: 200, url: req.url, headers: {}, body: gateHtml }),
    { options: { showR18: true } },
  );
  await assert.rejects(
    () => gateOn.registered.capabilities.manga.pages({ key: { id: "666", host: "www.manhuagui.com" }, chapterId: "801" }, gateOn.context),
    (err) => err.__flarePluginError?.code === "Remote",
  );
});


test("catalog, search, and detail covers include portrait 3:4 fallback or explicit HTML dimensions", async () => {
  const { registered, context } = createPluginHarness(async (req) => {
    if (req.url.includes("/list/view_p1.html")) {
      return {
        status: 200,
        url: req.url,
        headers: {},
        body: `<html><body>
          <ul id="contList">
            <li>
              <a class="bcover" href="/comic/1001/" title="Default Portrait">
                <img src="https://cf.hamreus.com/cpic/m/1001.jpg" />
                <span class="tt">更新至第10话</span>
              </a>
              <p class="ell"><a href="/comic/1001/">Default Portrait</a></p>
            </li>
            <li>
              <a class="bcover" href="/comic/1002/" title="Explicit Sized">
                <img src="https://cf.hamreus.com/cpic/m/1002.jpg" width="180" height="254" />
                <span class="tt">完结</span>
              </a>
              <p class="ell"><a href="/comic/1002/">Explicit Sized</a></p>
            </li>
          </ul>
        </body></html>`,
      };
    }
    if (req.url.includes("/s/")) {
      return {
        status: 200,
        url: req.url,
        headers: {},
        body: `<html><body>
          <div class="book-result"><ul><li>
            <div class="book-cover"><a class="bcover" href="/comic/1003/"><img src="https://cf.hamreus.com/cpic/m/1003.jpg" style="width:200px;height:267px" /></a></div>
            <div class="book-detail"><dl><dt><a href="/comic/1003/" title="Search Sized">Search Sized</a></dt></dl></div>
          </li></ul></div>
        </body></html>`,
      };
    }
    if (req.url.includes("/comic/1001/")) {
      return {
        status: 200,
        url: req.url,
        headers: {},
        body: `<html><body>
          <div class="book-title"><h1>Default Portrait</h1></div>
          <p class="hcover"><img src="https://cf.hamreus.com/cpic/b/1001.jpg" /></p>
          <div id="chapter-list-0"><ul><li><a class="status0" href="/comic/1001/1.html" title="第1话">第1话</a></li></ul></div>
        </body></html>`,
      };
    }
    return { status: 404, url: req.url, headers: {}, body: "" };
  });

  const cat = await registered.capabilities.timeline.page(
    { timelineId: "popular", parameters: { feed: "view" }, page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(cat.items[0].post.media[0].width, 210);
  assert.equal(cat.items[0].post.media[0].height, 280);
  assert.equal(cat.items[1].post.media[0].width, 180);
  assert.equal(cat.items[1].post.media[0].height, 254);

  const search = await registered.capabilities.search.searchPage(
    { query: "sized", tabId: "comics", page: { direction: "refresh", limit: 20, parameters: {} } },
    context,
  );
  assert.equal(search.items[0].post.media[0].width, 200);
  assert.equal(search.items[0].post.media[0].height, 267);

  const detail = await registered.capabilities.manga.detail({ key: { id: "1001", host: "www.manhuagui.com" } }, context);
  assert.equal(detail.cover.width, 210);
  assert.equal(detail.cover.height, 280);
});

test("R18 chapter with #erroraudit_show + SMH.imgData succeeds when showR18=true, and unpacker skips decoy packed scripts", async () => {
  const lz = await importTsModule("src/lzstring.ts");

  const dict = [
    "SMH", "imgData", "files", "path", "sl", "ps2", "r18_comic", "001.jpg.webp", "002.jpg.webp", "1766680000", "r18_sig", "preInit",
  ].join("|");
  const b64 = lz.compressToBase64(dict);
  const payload = `0.1({"3":"/5/6/","2":["7","8"],"4":{"e":9,"m":"a"}}).b();`;
  // Mirror real Manhuagui R18 chapter HTML: #erroraudit_show is ALWAYS present in server HTML
  // (removed client-side by browser JS when isAdult=1), alongside SMH.imgData.
  // Also place a decoy eval(function(p,a,c,k,e,d)...) before the real SMH.imgData packed script.
  const decoyScript = `<script>eval(function(p,a,c,k,e,d){return p;}('0.1("decoy");',62,2,'console|log'.split('|'),0,{}))</script>`;
  const r18ChapterHtml = `<!doctype html><html><body>
    <div id="erroraudit_show">R18 warning removed by browser JS</div>
    ${decoyScript}
    <script>window["\\x65\\x76\\x61\\x6c"](function(p,a,c,k,e,d){return p;}('${payload}',62,12,'${b64}'['\\x73\\x70\\x6c\\x69\\x63']('\\x7c'),0,{}))</script>
  </body></html>`;

  // 1. showR18=false -> still blocked with Unsupported
  const offHarness = createPluginHarness(async (req) => ({ status: 200, url: req.url, headers: {}, body: r18ChapterHtml }));
  await assert.rejects(
    () => offHarness.registered.capabilities.manga.pages(
      { key: { id: "666", host: "www.manhuagui.com" }, chapterId: "801" },
      offHarness.context,
    ),
    (err) => err.__flarePluginError?.code === "Unsupported",
  );

  // 2. showR18=true -> sends Cookie isAdult=1, ignores DOM #erroraudit_show, skips decoy, parses pages!
  const onHarness = createPluginHarness(
    async (req) => ({ status: 200, url: req.url, headers: {}, body: r18ChapterHtml }),
    { options: { showR18: true } },
  );
  const pages = await onHarness.registered.capabilities.manga.pages(
    { key: { id: "666", host: "www.manhuagui.com" }, chapterId: "801" },
    onHarness.context,
  );
  assert.deepEqual(onHarness.httpLog[0].cookies, [{ name: "isAdult", value: "1" }]);
  assert.equal(pages.pages.length, 2);
  assert.equal(pages.totalCount, 2);

  const img = await onHarness.registered.capabilities.manga.pageImage(
    {
      key: { id: "666", host: "www.manhuagui.com" },
      chapterId: "801",
      pageId: "1",
      pageToken: pages.pages[0].pageToken,
      attempt: 0,
      reason: "initial",
    },
    onHarness.context,
  );
  assert.equal(img.url, "https://i.hamreus.com/ps2/r18_comic/001.jpg.webp?e=1766680000&m=r18_sig");

  // 3. R18 detail with whitespace-wrapped #__VIEWSTATE decodes cleanly
  const hiddenFragment = `<h4><span>单话</span></h4><div id="chapter-list-0"><ul><li><a href="/comic/666/801.html" title="第1话" class="status0">第1话</a></li></ul></div>`;
  const wrappedB64 = lz.compressToBase64(hiddenFragment).replace(/(.{16})/g, "$1\n");
  const wrappedDetailHtml = `<html><body>
    <div class="book-title"><h1>Wrapped R18</h1></div>
    <div id="erroraudit_show"></div>
    <input id="__VIEWSTATE" value="${wrappedB64}" />
  </body></html>`;
  const detailHarness = createPluginHarness(
    async (req) => ({ status: 200, url: req.url, headers: {}, body: wrappedDetailHtml }),
    { options: { showR18: true } },
  );
  const detail = await detailHarness.registered.capabilities.manga.detail(
    { key: { id: "666", host: "www.manhuagui.com" } },
    detailHarness.context,
  );
  assert.equal(detail.chapterGroups.length, 1);
  assert.equal(detail.chapterGroups[0].chapters[0].id, "801");
});
