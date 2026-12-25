import { MpvDispatchResult, MpvImageItem } from "../types";
import { extractDimensions, normalizeHttpsUrl } from "./list";

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function is509Url(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\/509\.gif(?:[?#]|$)/i.test(url);
}

export async function parseImagePageHtml(
  html: string,
  baseUrl: string,
): Promise<{
  imageUrl: string;
  nlToken: string | null;
  fullImgUrl: string | null;
  width?: number;
  height?: number;
  is509: boolean;
}> {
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
      fullImgI6: { selector: "#i6 a[href*='fullimg']", extract: "attr", name: "href", absoluteUrl: true },
    },
  });

  const imageUrl = normalizeHttpsUrl(asString(extracted.imgSrc)) || "";
  const is509 =
    is509Url(imageUrl) ||
    html.includes("509.gif") ||
    html.includes("You have temporarily reached the limit for how many images");

  const onclick = asString(extracted.loadFailOnclick);
  const nlMatch = /nl\(\s*'([^']+)'\s*\)/i.exec(onclick) || /nl\(\s*"([^"]+)"\s*\)/i.exec(onclick);
  const nlToken = nlMatch && nlMatch[1].trim() ? nlMatch[1].trim() : null;

  const fullImgUrl =
    normalizeHttpsUrl(asString(extracted.fullImgI7)) ||
    normalizeHttpsUrl(asString(extracted.fullImgI6)) ||
    null;

  const dims = extractDimensions([
    { style: asString(extracted.imgStyle), width: asString(extracted.imgWidth), height: asString(extracted.imgHeight) },
  ]);

  return {
    imageUrl,
    nlToken,
    fullImgUrl,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    is509,
  };
}

function extractBalancedJsonArray(source: string, startBracketIndex: number): string | null {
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

export function parseMpvPageHtml(html: string): { mpvkey: string; imagelist: MpvImageItem[] } | null {
  const keyMatch = /var\s+mpvkey\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!keyMatch || !keyMatch[1].trim()) return null;

  const listAssign = /var\s+imagelist\s*=\s*\[/i.exec(html);
  if (!listAssign) return null;
  const bracketIdx = listAssign.index + listAssign[0].length - 1;
  const jsonSlice = extractBalancedJsonArray(html, bracketIdx);
  if (!jsonSlice) return null;

  try {
    const parsed = JSON.parse(jsonSlice) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const imagelist: MpvImageItem[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const k = typeof obj.k === "string" ? obj.k.trim() : "";
      if (!k) continue;
      const n = typeof obj.n === "string" ? obj.n : "";
      const t = typeof obj.t === "string" ? obj.t : undefined;
      imagelist.push(t ? { n, k, t } : { n, k });
    }
    if (!imagelist.length) return null;
    return { mpvkey: keyMatch[1].trim(), imagelist };
  } catch {
    return null;
  }
}

export function parseMpvDispatchJson(body: string): MpvDispatchResult {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw flare.error({
      code: "InvalidResponse",
      message: { key: "error.invalidResponse", fallback: "站点返回了无法解析的页面结构" },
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
      height: typeof data.yres === "number" || typeof data.yres === "string" ? String(data.yres) : null,
    },
  ]);

  return {
    imageUrl,
    fullImgPath: rawFull,
    nlToken,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    is509,
    error,
  };
}
