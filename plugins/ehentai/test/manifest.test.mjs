import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function readJson(relPath) {
  return JSON.parse(readFileSync(join(ROOT, relPath), "utf8"));
}

function collectManifestKeys(node, out = new Set()) {
  if (Array.isArray(node)) {
    for (const item of node) collectManifestKeys(item, out);
  } else if (node && typeof node === "object") {
    if (typeof node.key === "string" && typeof node.fallback === "string") {
      out.add(node.key);
    }
    for (const value of Object.values(node)) collectManifestKeys(value, out);
  }
  return out;
}

test("manifest.json validates strictly against flare-plugin-sdk@0.1.0-beta.15 schema", () => {
  const schemaPath = fileURLToPath(
    import.meta.resolve("flare-plugin-sdk/skill/flare-plugin/manifest.schema.json"),
  );
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const manifest = readJson("manifest.json");

  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  const ok = validate(manifest);
  assert.equal(ok, true, `Schema validation failed: ${JSON.stringify(validate.errors, null, 2)}`);
});

test("manifest.json declares dual origins, guest mode, dual login, and 9 capabilities", () => {
  const manifest = readJson("manifest.json");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.apiVersion, 2);
  assert.equal(manifest.id, "moe.tlaster.ehentai");
  assert.equal(manifest.platform.id, "EHentai");
  assert.equal(manifest.platform.allowCustomOrigin, false);
  assert.deepEqual(
    manifest.platform.recommendedOrigins.map((o) => o.origin),
    ["https://e-hentai.org", "https://exhentai.org"],
  );
  assert.deepEqual(manifest.platform.guest, {
    enabled: true,
    origin: "https://e-hentai.org",
  });
  assert.equal(manifest.platform.showGalleryContent, true);
  assert.equal(manifest.platform.mediaLayout, "grid");
  assert.equal(manifest.permissions.mediaNetwork, true);
  assert.deepEqual(
    [...manifest.permissions.authOrigins].sort(),
    ["https://e-hentai.org", "https://exhentai.org", "https://forums.e-hentai.org"],
  );
  assert.deepEqual(
    [...manifest.permissions.httpOrigins].sort(),
    [
      "https://api.e-hentai.org",
      "https://e-hentai.org",
      "https://exhentai.org",
      "https://forums.e-hentai.org",
    ],
  );

  // Login methods: WebCookie ("browser") + CredentialImport ("cookie")
  assert.equal(manifest.platform.loginMethods.length, 2);
  const browserLogin = manifest.platform.loginMethods.find((m) => m.id === "browser");
  const cookieLogin = manifest.platform.loginMethods.find((m) => m.id === "cookie");
  assert.ok(browserLogin && browserLogin.interaction === "WebCookie");
  assert.equal(browserLogin.cookie.startUrl, "https://forums.e-hentai.org/index.php?act=Login");
  assert.ok(cookieLogin && cookieLogin.interaction === "CredentialImport");

  // Session challenge probes only cf_clearance (no required auth cookies, no seedCookies assumption)
  const challengeCap = manifest.platform.capabilities["flare.datasource.session-challenge/v1"];
  assert.ok(challengeCap);
  assert.deepEqual(challengeCap.challengeProbes, [
    {
      url: "$accountOrigin/",
      cookies: [{ name: "cf_clearance", required: true }],
    },
  ]);

  // All 9 capabilities declared
  const expectedCaps = [
    "flare.datasource.timeline/v1",
    "flare.datasource.tab-catalog/v1",
    "flare.datasource.timeline-page/v1",
    "flare.datasource.search/v1",
    "flare.datasource.profile/v1",
    "flare.datasource.manga/v1",
    "flare.datasource.post/v1",
    "flare.datasource.session-challenge/v1",
    "flare.datasource.account-capabilities/v1",
  ];
  assert.deepEqual(Object.keys(manifest.platform.capabilities).sort(), expectedCaps.sort());
  // post/v1 declares mutate only (no detail)
  assert.deepEqual(
    Object.keys(manifest.platform.capabilities["flare.datasource.post/v1"].operations),
    ["mutate"],
  );

  // Static timelines: frontpage (default), popular, toplist
  assert.deepEqual(
    manifest.platform.timelines.map((t) => t.id),
    ["frontpage", "popular", "toplist"],
  );
  assert.equal(manifest.platform.timelines[0].defaultForNewAccount, true);

  // Profile tabs: uploads, favorites (selfOnly), watched (selfOnly)
  assert.deepEqual(
    manifest.platform.profileTabs.map((t) => [t.id, Boolean(t.selfOnly)]),
    [
      ["uploads", false],
      ["favorites", true],
      ["watched", true],
    ],
  );

  // Search tabs: galleries (13 filters) + uploaders
  assert.deepEqual(
    manifest.platform.searchTabs.map((t) => [t.id, t.kind]),
    [
      ["galleries", "gallery"],
      ["uploaders", "users"],
    ],
  );
  assert.equal(manifest.platform.searchTabs[0].filter.options.length, 13);
  assert.equal(manifest.platform.searchTabs[0].filter.defaultOptionId, "default");
});

test("locales have complete parity across zh-CN, zh-TW, en and cover all manifest keys", () => {
  const manifest = readJson("manifest.json");
  const requiredKeys = collectManifestKeys(manifest);
  const catalogs = {
    "zh-CN": readJson("locales/zh-CN.json"),
    "zh-TW": readJson("locales/zh-TW.json"),
    en: readJson("locales/en.json"),
  };
  const enKeys = Object.keys(catalogs.en).sort();
  for (const [locale, catalog] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(catalog).sort(), enKeys, `${locale} keys mismatch en.json`);
    for (const key of requiredKeys) {
      assert.ok(
        typeof catalog[key] === "string" && catalog[key].trim().length > 0,
        `${locale} missing manifest key: ${key}`,
      );
    }
  }
});

test("assets/icon.png is a valid PNG file", () => {
  const iconPath = join(ROOT, "assets/icon.png");
  assert.equal(existsSync(iconPath), true);
  const buf = readFileSync(iconPath);
  assert.ok(buf.length > 100);
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
