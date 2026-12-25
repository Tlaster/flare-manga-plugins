import { decompressFromBase64 } from "./lzstring";

export interface ChapterImagePayload {
  path: string;
  files: string[];
  e: string;
  m: string;
}

const WINDOW_PACKED_SCRIPT_REGEX =
  /window\[[^\]]+\]\s*\(\s*(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
const EVAL_PACKED_SCRIPT_REGEX =
  /\beval\s*\(\s*(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
const PACKED_SCRIPT_FALLBACK_REGEX =
  /(\(?function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)\s*\{[\s\S]+?,\s*0\s*,\s*\{\s*\}\s*\)\)?)/g;
const LZ_DICTIONARY_CALL_REGEX =
  /['"]([0-9A-Za-z+/=]+)['"]\[['"][^'"]+['"]\]\(['"][^'"]*['"]\)/;
const PACKED_ARGS_REGEX =
  /\}\(\s*'((?:\\[\s\S]|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\[\s\S]|[^'\\])*)'\.split\(\s*['"]\|['"]\s*\)/;

function parseRadix(token: string, radix: number): number {
  if (!token || radix < 2 || radix > 62) return -1;
  let value = 0;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    let digit = -1;
    if (code >= 48 && code <= 57) {
      digit = code - 48; // 0-9
    } else if (code >= 97 && code <= 122) {
      digit = code - 97 + 10; // a-z
    } else if (code >= 65 && code <= 90) {
      digit = code - 65 + 36; // A-Z
    }
    if (digit < 0 || digit >= radix) return -1;
    value = value * radix + digit;
  }
  return value;
}

function unescapeSingleQuotedJsString(raw: string): string {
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
        out += "\t";
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Unpacks Dean Edwards p,a,c,k,e,d JavaScript without eval() or Function().
 */
export function unpackDeanEdwards(packedScript: string): string {
  const expanded = packedScript.replace(LZ_DICTIONARY_CALL_REGEX, (_full, b64: string) => {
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
    return replacement !== undefined && replacement !== "" ? replacement : word;
  });
}

function extractBalancedJsonObject(source: string): string {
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

function parseCandidatePayload(packedScript: string): ChapterImagePayload {
  const unpacked = unpackDeanEdwards(packedScript);
  const jsonText = extractBalancedJsonObject(unpacked);

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Failed to parse chapter image JSON");
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Chapter image payload is not an object");
  }

  const record = parsed as Record<string, unknown>;
  const path = typeof record.path === "string" ? record.path : "";
  const rawFiles = Array.isArray(record.files) ? record.files : [];
  const files = rawFiles.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  const sl = record.sl && typeof record.sl === "object" ? (record.sl as Record<string, unknown>) : {};
  const e = sl.e === undefined || sl.e === null ? "" : String(sl.e);
  const m = sl.m === undefined || sl.m === null ? "" : String(sl.m);

  if (!path || files.length === 0) {
    throw new Error("Chapter image payload contains no pages");
  }

  return { path, files, e, m };
}

/**
 * Extracts Manhuagui's SMH.imgData({ path, files, sl: { e, m } }) payload from chapter HTML.
 * Tries `window[...]` packed scripts first, then `eval(...)`, then bare packed functions so
 * unrelated packed scripts earlier on the page cannot shadow the chapter image payload.
 */
export function extractChapterImageData(html: string): ChapterImagePayload {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const collect = (re: RegExp) => {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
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

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return parseCandidatePayload(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to extract chapter image payload");
}
