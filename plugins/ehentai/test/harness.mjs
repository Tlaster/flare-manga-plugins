import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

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

function parseMiniDom(html) {
  const root = { tag: "#root", attrs: Object.create(null), children: [], parent: null, text: "", rawInner: "" };
  const stack = [root];
  const tokenRe =
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<\/([A-Za-z][A-Za-z0-9]*)\s*>|<([A-Za-z][A-Za-z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/gi;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const parent = stack[stack.length - 1];
    const whole = m[0];
    if (whole.startsWith("<!--")) continue;
    if (/^<script\b/i.test(whole) || /^<style\b/i.test(whole)) {
      const tagMatch = /^<(script|style)\b([^>]*)>([\s\S]*)<\/\1>$/i.exec(whole);
      if (tagMatch) {
        const node = {
          tag: tagMatch[1].toLowerCase(),
          attrs: parseHtmlAttributes(tagMatch[2] || ""),
          children: [{ tag: "#text", attrs: Object.create(null), children: [], parent: null, text: tagMatch[3] }],
          parent,
          text: "",
        };
        node.children[0].parent = node;
        parent.children.push(node);
      }
      continue;
    }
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
      parent.children.push({
        tag: "#text",
        attrs: Object.create(null),
        children: [],
        parent,
        text: decodeHtmlEntities(m[5]),
      });
    }
  }
  return root;
}

function nodeText(node) {
  if (node.tag === "#text") return node.text;
  return node.children.map(nodeText).join("").replace(/\s+/g, " ").trim();
}

function nodeOwnText(node) {
  if (node.tag === "#text") return node.text.trim();
  return node.children
    .filter((c) => c.tag === "#text")
    .map((c) => c.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtmlAttr(v) {
  return String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlText(v) {
  return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function serializeInnerHtml(node) {
  return node.children
    .map((child) => {
      if (child.tag === "#text") return escapeHtmlText(child.text);
      const attrs = Object.entries(child.attrs)
        .map(([k, v]) => ` ${k}="${escapeHtmlAttr(v)}"`)
        .join("");
      if (VOID_TAGS.has(child.tag)) return `<${child.tag}${attrs}>`;
      return `<${child.tag}${attrs}>${serializeInnerHtml(child)}</${child.tag}>`;
    })
    .join("");
}

function matchesSimpleSelector(node, sel) {
  if (node.tag === "#text" || node.tag === "#root") return false;
  let rest = sel.trim();

  // :not(...)
  const notRe = /:not\(([^)]+)\)/g;
  let nm;
  while ((nm = notRe.exec(rest)) !== null) {
    if (matchesSimpleSelector(node, nm[1])) return false;
  }
  rest = rest.replace(/:not\([^)]+\)/g, "");

  // :contains(...)
  const containsRe = /:contains\(([^)]+)\)/g;
  let cm;
  while ((cm = containsRe.exec(rest)) !== null) {
    const needle = cm[1].replace(/^['"]|['"]$/g, "");
    if (!nodeText(node).includes(needle)) return false;
  }
  rest = rest.replace(/:contains\([^)]+\)/g, "");

  // [attr op val] or [attr]
  const attrRe = /\[([a-zA-Z0-9_-]+)(?:(\*=|\^=|\$=|=)([^\]]+))?\]/g;
  let am;
  while ((am = attrRe.exec(rest)) !== null) {
    const attrName = am[1].toLowerCase();
    const op = am[2];
    const actual = node.attrs[attrName];
    if (actual === undefined) return false;
    if (op) {
      const expected = am[3].replace(/^['"]|['"]$/g, "");
      if (op === "=" && actual !== expected) return false;
      if (op === "^=" && !actual.startsWith(expected)) return false;
      if (op === "$=" && !actual.endsWith(expected)) return false;
      if (op === "*=" && !actual.includes(expected)) return false;
    }
  }
  rest = rest.replace(/\[[^\]]+\]/g, "");

  // #id
  const idMatch = /#([A-Za-z0-9_-]+)/.exec(rest);
  if (idMatch) {
    if (node.attrs.id !== idMatch[1]) return false;
    rest = rest.replace(/#[A-Za-z0-9_-]+/, "");
  }

  // .classes
  const classes = [];
  const clsRe = /\.([A-Za-z0-9_-]+)/g;
  let clm;
  while ((clm = clsRe.exec(rest)) !== null) {
    classes.push(clm[1]);
  }
  if (classes.length) {
    const nodeClasses = (node.attrs.class || "").split(/\s+/).filter(Boolean);
    for (const c of classes) {
      if (!nodeClasses.includes(c)) return false;
    }
    rest = rest.replace(/\.[A-Za-z0-9_-]+/g, "");
  }

  const tag = rest.trim().toLowerCase();
  if (tag && tag !== "*" && node.tag !== tag) return false;
  return true;
}

function querySingleSelector(scopeNode, selector) {
  // Parse combinators (descendant space or direct child ">")
  const tokens = [];
  const cleaned = selector.trim().replace(/\s*>\s*/g, " > ");
  let cur = "";
  let depth = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === " " && depth === 0) {
      if (cur) tokens.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);

  // Build steps: [{ comb: "desc" | "child", sel }]
  const steps = [];
  let nextComb = "desc";
  for (const tok of tokens) {
    if (tok === ">") {
      nextComb = "child";
    } else {
      steps.push({ comb: nextComb, sel: tok });
      nextComb = "desc";
    }
  }
  if (!steps.length) return [];

  function collectDescendants(node, out) {
    for (const child of node.children) {
      if (child.tag !== "#text") {
        out.push(child);
        collectDescendants(child, out);
      }
    }
  }

  let current = [scopeNode];
  for (const step of steps) {
    const next = [];
    const seen = new Set();
    for (const base of current) {
      const candidates =
        step.comb === "child"
          ? base.children.filter((c) => c.tag !== "#text")
          : (() => {
              const list = [];
              collectDescendants(base, list);
              return list;
            })();
      for (const cand of candidates) {
        if (!seen.has(cand) && matchesSimpleSelector(cand, step.sel)) {
          seen.add(cand);
          next.push(cand);
        }
      }
    }
    current = next;
  }
  return current;
}

function querySelectorAll(scopeNode, selector) {
  const parts = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  const out = [];
  const seen = new Set();
  for (const part of parts) {
    for (const match of querySingleSelector(scopeNode, part)) {
      if (!seen.has(match)) {
        seen.add(match);
        out.push(match);
      }
    }
  }
  return out;
}

function resolveAbsoluteUrl(raw, baseUrl) {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^javascript:/i.test(trimmed) || /^data:/i.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "https:" && resolved.protocol !== "http:") return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractNodeValue(node, rule, baseUrl) {
  if (!node) return rule.extract === "exists" ? false : null;
  if (rule.fields) {
    const obj = {};
    for (const [key, subRule] of Object.entries(rule.fields)) {
      obj[key] = applyRule(node, subRule, baseUrl);
    }
    return obj;
  }
  const mode = rule.extract || "text";
  if (mode === "exists") return true;
  if (mode === "text") return nodeText(node);
  if (mode === "ownText") return nodeOwnText(node);
  if (mode === "html") return serializeInnerHtml(node);
  if (mode === "attr") {
    const raw = node.attrs[String(rule.name || "").toLowerCase()];
    if (raw === undefined) return null;
    return rule.absoluteUrl ? resolveAbsoluteUrl(raw, baseUrl) : raw;
  }
  return null;
}

function applyRule(scopeNode, rule, baseUrl) {
  if (!rule.selector) {
    return extractNodeValue(scopeNode, rule, baseUrl);
  }
  const matches = querySelectorAll(scopeNode, rule.selector);
  if (rule.all) {
    return matches.map((el) => extractNodeValue(el, rule, baseUrl));
  }
  if (rule.extract === "exists") return matches.length > 0;
  return matches.length ? extractNodeValue(matches[0], rule, baseUrl) : null;
}

export function createSharedStorage(initial = {}) {
  const namespaces = new Map();
  for (const [ns, values] of Object.entries(initial)) {
    namespaces.set(ns, { revision: 1, values: structuredClone(values) });
  }
  let injectConflict = null;

  return {
    namespaces,
    injectConflictOnce(namespace, times = 1) {
      injectConflict = { namespace, remaining: times };
    },
    open(namespace) {
      return {
        async read(keys) {
          const entry = namespaces.get(namespace) || { revision: 0, values: {} };
          if (!keys) {
            return { values: structuredClone(entry.values), revision: String(entry.revision) };
          }
          const out = {};
          for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(entry.values, k)) {
              out[k] = structuredClone(entry.values[k]);
            }
          }
          return { values: out, revision: String(entry.revision) };
        },
        async write(patch, opts) {
          const entry = namespaces.get(namespace) || { revision: 0, values: {} };
          if (injectConflict && injectConflict.namespace === namespace && injectConflict.remaining > 0) {
            injectConflict.remaining -= 1;
            const err = new Error("Storage conflict");
            err.code = "storage.conflict";
            throw err;
          }
          if (opts && opts.expectedRevision !== undefined && String(entry.revision) !== String(opts.expectedRevision)) {
            const err = new Error("Storage conflict");
            err.code = "storage.conflict";
            throw err;
          }
          const next = structuredClone(entry.values);
          if (patch.remove) {
            for (const k of patch.remove) delete next[k];
          }
          if (patch.set) {
            for (const [k, v] of Object.entries(patch.set)) next[k] = structuredClone(v);
          }
          const nextRev = entry.revision + 1;
          namespaces.set(namespace, { revision: nextRev, values: next });
          return { revision: String(nextRev) };
        },
      };
    },
  };
}

export function createMockHost(config = {}) {
  const storage = config.storage || createSharedStorage(config.initialStorage || {});
  const credentialState = config.credentialState || {
    value: config.initialCredential ? structuredClone(config.initialCredential) : null,
    revision: 1,
  };
  const httpLog = [];

  const flare = {
    error(err) {
      const e = new Error(err?.message?.value || err?.message?.fallback || err?.code || "PluginError");
      e.isFlareError = true;
      e.flareError = structuredClone(err);
      e.code = err?.code;
      return e;
    },
    http: {
      async request(req) {
        const snapshot = structuredClone(req);
        httpLog.push(snapshot);
        if (!config.httpHandler) {
          throw new Error(`Unexpected HTTP request: ${req.method || "GET"} ${req.url}`);
        }
        return config.httpHandler(snapshot);
      },
    },
    storage: {
      open: (ns) => storage.open(ns),
    },
    credential: {
      async read(opts) {
        if (credentialState.value === null) {
          const err = new Error("Credential unavailable");
          err.code = "credential.denied";
          throw err;
        }
        const value = structuredClone(credentialState.value);
        if (opts && opts.withRevision) {
          return { value, revision: String(credentialState.revision) };
        }
        return value;
      },
      async replace(next, opts) {
        if (
          opts &&
          opts.expectedRevision !== undefined &&
          String(credentialState.revision) !== String(opts.expectedRevision)
        ) {
          return false;
        }
        credentialState.value = structuredClone(next);
        credentialState.revision += 1;
        return true;
      },
    },
    html: {
      async extract({ html, baseUrl, spec }) {
        const dom = parseMiniDom(String(html || ""));
        const out = {};
        for (const [key, rule] of Object.entries(spec || {})) {
          out[key] = applyRule(dom, rule, baseUrl || "https://e-hentai.org/");
        }
        return out;
      },
      async query({ html, baseUrl, selector, limit, fields }) {
        const dom = parseMiniDom(String(html || ""));
        const matches = querySelectorAll(dom, selector);
        const sliced = typeof limit === "number" ? matches.slice(0, limit) : matches;
        const resolvedBase = baseUrl || "https://e-hentai.org/";
        return sliced.map((el) => {
          const obj = {};
          for (const [key, subRule] of Object.entries(fields || {})) {
            obj[key] = applyRule(el, subRule, resolvedBase);
          }
          return obj;
        });
      },
      async decodeEntities(input) {
        return decodeHtmlEntities(input);
      },
    },
    locale: {
      async current() {
        return config.locale || "zh-CN";
      },
    },
  };

  function evaluatePluginBundle(code) {
    let registered = null;
    const sandbox = {
      flare,
      defineFlareSocialPlugin(def) {
        if (registered) throw new Error("Duplicate defineFlareSocialPlugin");
        registered = def;
      },
    };
    vm.runInNewContext(code, sandbox, { filename: "plugin.js" });
    if (!registered) throw new Error("defineFlareSocialPlugin was not called");
    return registered;
  }

  return { flare, storage, credentialState, httpLog, evaluatePluginBundle };
}

export async function loadTsModule(relPath, host) {
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [relPath],
    bundle: true,
    format: "iife",
    globalName: "__mod",
    platform: "neutral",
    target: "es2020",
    write: false,
  });
  const code = result.outputFiles[0].text;
  const sandbox = { flare: host.flare };
  vm.runInNewContext(code, sandbox, { filename: relPath });
  return sandbox.__mod;
}

export function normalizeWire(value) {
  return JSON.parse(JSON.stringify(value));
}

export function makeContext(overrides = {}) {
  const origin = overrides.origin || "https://e-hentai.org";
  const scope = overrides.scope || "account";
  return {
    pluginId: "moe.tlaster.ehentai",
    platformId: "EHentai",
    packageHash: "a".repeat(64),
    scope,
    origin,
    accountId: scope === "account" ? overrides.accountId || "123456" : undefined,
    locale: overrides.locale || "zh-CN",
    approvedOrigins: [
      origin,
      "https://e-hentai.org",
      "https://exhentai.org",
      "https://forums.e-hentai.org",
      "https://api.e-hentai.org",
    ],
    credentialAvailable: scope === "account",
    ...overrides,
  };
}
