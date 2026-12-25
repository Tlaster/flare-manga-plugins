import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createMockHost, createSharedStorage, makeContext, normalizeWire, ROOT } from "./harness.mjs";

test("built plugin.js is pure ES2020 with zero forbidden browser/Node globals or dynamic code", () => {
  const code = readFileSync(join(ROOT, "plugin.js"), "utf8");
  assert.ok(code.length > 5000);
  const forbidden = [
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bimport\s*\(/,
    /\brequire\s*\(/,
    /\bprocess\./,
    /\bBuffer\b/,
    /\bwindow\./,
    /\bdocument\./,
    /\bfetch\s*\(/,
    /\bURLSearchParams\b/,
    /\bsetTimeout\s*\(/,
  ];
  for (const re of forbidden) {
    assert.equal(re.test(code), false, `Forbidden pattern found in plugin.js: ${re}`);
  }
});

test("offline settings/ bundle complies with Flare CSP (zero inline scripts, zero external resources)", () => {
  for (const rel of ["settings/index.html", "settings/style.css", "settings/settings.mjs", "settings/sdk.mjs"]) {
    assert.equal(existsSync(join(ROOT, rel)), true, `Missing ${rel}`);
  }
  const html = readFileSync(join(ROOT, "settings/index.html"), "utf8");
  // No inline script bodies
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(html), false, "Inline <script> forbidden");
  // No inline event handlers
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, "Inline on*= handler forbidden");
  // No external http(s) resource links
  assert.equal(/\b(?:src|href)\s*=\s*["']https?:\/\//i.test(html), false, "External URLs forbidden in offline settings");
});

test("settings category bitmask helper round-trips excludedCats cleanly", async () => {
  const helperPath = pathToFileURL(join(ROOT, "settings/helpers.mjs")).href;
  const helpers = await import(helperPath);

  // All 10 checked -> excludedCats = 0
  assert.equal(helpers.computeExcludedCatsFromChecked(helpers.ALL_CATEGORY_BITS), 0);
  // None checked -> excludedCats = 1023
  assert.equal(helpers.computeExcludedCatsFromChecked([]), 1023);
  // Only Doujinshi (2) and Manga (4) checked -> excludedCats = 1023 - 6 = 1017
  assert.equal(helpers.computeExcludedCatsFromChecked([2, 4]), 1017);
  assert.deepEqual(helpers.extractCheckedFromExcludedCats(1017).sort((a, b) => a - b), [2, 4]);
});

test("end-to-end built plugin.js: guest E-Hentai browse -> detail -> pages -> 3 isolated worker VMs pageImage with ?nl= retry", async () => {
  const code = readFileSync(join(ROOT, "plugin.js"), "utf8");
  const shared = createSharedStorage();
  const requests = [];

  const httpHandler = (req) => {
    requests.push(`${req.method || "GET"} ${req.url}`);
    if (req.url === "https://e-hentai.org/") {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<!doctype html><html><body><div id="nb"></div><div class="itg gld"><div class="gl1t">
          <div class="gl4t"><a href="https://e-hentai.org/g/8001/abcdef0123/">Guest Gallery</a></div>
          <div class="gl3t"><a href="https://e-hentai.org/g/8001/abcdef0123/"><img src="https://ehgt.org/t/80/cover.jpg" /></a></div>
          <div class="gl5t"><div class="cs">Manga</div><div>2025-12-10 08:00</div><div>2 pages</div></div>
        </div></div></body></html>`,
      };
    }
    if (req.url.startsWith("https://e-hentai.org/g/8001/abcdef0123/")) {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<!doctype html><html><body><div id="nb"></div>
          <div id="gd1"><div style="background:url(https://ehgt.org/t/80/cover.jpg)"></div></div>
          <h1 id="gn">Guest Gallery</h1><h1 id="gj">ゲスト漫画</h1>
          <div id="gdc"><div class="cs">Manga</div></div><div id="gdn"><a href="/uploader/GUp">GUp</a></div>
          <div id="gdd"><table><tr><td class="gdt1">Posted:</td><td class="gdt2">2025-12-10 08:00</td></tr><tr><td class="gdt1">Length:</td><td class="gdt2">2 pages</td></tr></table></div>
          <div id="taglist"><table><tr><td class="tc">artist:</td><td><div><a href="/tag/artist:demo">demo</a></div></td></tr></table></div>
          <div id="gdt">
            <a href="https://e-hentai.org/s/1111111111/8001-1"><img src="https://ehgt.org/t/80/p1.jpg" /></a>
            <a href="https://e-hentai.org/s/2222222222/8001-2"><img src="https://ehgt.org/t/80/p2.jpg" /></a>
          </div><div id="cdiv"></div></body></html>`,
      };
    }
    if (req.url === "https://e-hentai.org/s/1111111111/8001-1") {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<div id="i3"><img id="img" src="https://n1.hath.network:12345/h/p1.jpg" /></div><div id="i6"><a id="loadfail" onclick="return nl('retry-p1')">retry</a></div>`,
      };
    }
    if (req.url === "https://e-hentai.org/s/1111111111/8001-1?nl=retry-p1") {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<div id="i3"><img id="img" src="https://n2.hath.network:12345/h/p1_alt.jpg" /></div><div id="i6"><a id="loadfail" onclick="return nl('retry-p1-b')">retry</a></div>`,
      };
    }
    if (req.url === "https://e-hentai.org/s/2222222222/8001-2") {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<div id="i3"><img id="img" src="https://n3.hath.network:12345/h/p2.jpg" /></div><div id="i6"><a id="loadfail" onclick="return nl('retry-p2')">retry</a></div>`,
      };
    }
    throw new Error(`Unexpected ${req.method} ${req.url}`);
  };

  // Spawn 3 completely separate VMs sharing only flare.storage
  const hostMain = createMockHost({ storage: shared, httpHandler });
  const hostWorkerA = createMockHost({ storage: shared, httpHandler });
  const hostWorkerB = createMockHost({ storage: shared, httpHandler });

  const pluginMain = hostMain.evaluatePluginBundle(code);
  const pluginWorkerA = hostWorkerA.evaluatePluginBundle(code);
  const pluginWorkerB = hostWorkerB.evaluatePluginBundle(code);

  const guestCtx = makeContext({ origin: "https://e-hentai.org", scope: "guest", credentialAvailable: false });

  const feed = normalizeWire(
    await pluginMain.capabilities.timeline.page(
      { timelineId: "frontpage", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} },
      guestCtx,
    ),
  );
  assert.equal(feed.items.length, 1);
  const key = feed.items[0].post.key;

  const detail = normalizeWire(await pluginMain.capabilities.manga.detail({ key }, guestCtx));
  assert.equal(detail.title, "ゲスト漫画");
  assert.equal(detail.chapters.length, 1);

  const pages = normalizeWire(
    await pluginMain.capabilities.manga.pages({ key, chapterId: detail.chapters[0].id, offset: 0, limit: 20 }, guestCtx),
  );
  assert.equal(pages.totalCount, 2);
  assert.equal("endReached" in pages, false);

  // Worker A resolves page 1, Worker B resolves page 2 concurrently, then Worker B retries page 1 on imageLoadFailed
  const [p1, p2] = await Promise.all([
    pluginWorkerA.capabilities.manga.pageImage(
      { key, chapterId: detail.chapters[0].id, pageId: "1", pageToken: pages.pages[0].pageToken, attempt: 0, reason: "initial" },
      guestCtx,
    ),
    pluginWorkerB.capabilities.manga.pageImage(
      { key, chapterId: detail.chapters[0].id, pageId: "2", pageToken: pages.pages[1].pageToken, attempt: 0, reason: "initial" },
      guestCtx,
    ),
  ]);
  assert.equal(p1.url, "https://n1.hath.network:12345/h/p1.jpg");
  assert.equal(p2.url, "https://n3.hath.network:12345/h/p2.jpg");

  const p1Retry = normalizeWire(
    await pluginWorkerB.capabilities.manga.pageImage(
      {
        key,
        chapterId: detail.chapters[0].id,
        pageId: "1",
        pageToken: pages.pages[0].pageToken,
        attempt: 1,
        reason: "imageLoadFailed",
        failedUrl: p1.url,
      },
      guestCtx,
    ),
  );
  assert.equal(p1Retry.url, "https://n2.hath.network:12345/h/p1_alt.jpg");
});

test("end-to-end built plugin.js: ExHentai WebCookie -> tabCatalog -> Bookmark -> detail cache hit -> Sad Panda self-heal -> Cloudflare recovery", async () => {
  const code = readFileSync(join(ROOT, "plugin.js"), "utf8");
  let favState = false;
  let sadPandaOnce = false;
  let cfOnce = false;
  let detailFetches = 0;

  const host = createMockHost({
    httpHandler(req) {
      if (req.url === "https://e-hentai.org/uconfig.php") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="nb"></div><form id="uconfig"></form>` };
      }
      if (req.url.startsWith("https://forums.e-hentai.org/")) {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="profilename">ExUser</div>` };
      }
      if (req.method === "HEAD" && req.url === "https://exhentai.org/") {
        const ig = (req.cookies || []).find((c) => c.name === "igneous")?.value;
        if (ig === "old_ig") {
          return { status: 200, url: req.url, headers: { "content-type": ["image/gif"] }, body: "" };
        }
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"], "set-cookie": ["igneous=healed_ig; path=/"] },
          body: "",
        };
      }
      if (req.url === "https://exhentai.org/" && req.method === "GET") {
        if (sadPandaOnce) {
          sadPandaOnce = false;
          const err = new Error("non-UTF8");
          err.code = "host.unavailable";
          throw err;
        }
        if (cfOnce) {
          cfOnce = false;
          return { status: 403, url: req.url, headers: { "cf-mitigated": ["challenge"] }, body: "/cdn-cgi/challenge-platform" };
        }
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="nb"></div><div class="itg gld"></div>` };
      }
      if (req.url === "https://exhentai.org/favorites.php") {
        const fps = Array.from({ length: 10 }, (_, i) => `<div class="fp"><div>${i}</div><div class="i"></div><div>Folder ${i}</div></div>`).join("");
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="nb"></div>${fps}<div class="fp fps">All</div>` };
      }
      if (req.url.includes("/gallerypopups.php") && req.method === "POST") {
        favState = req.body.values.favcat !== "favdel";
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: "OK" };
      }
      if (req.url.includes("/g/9001/abcdef1234/")) {
        detailFetches += 1;
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: `<div id="nb"></div><div id="gd1"><div style="background:url(https://s.exhentai.org/t/90/c.jpg)"></div></div>
                 <h1 id="gn">Ex Gallery</h1><div id="gdc"><div class="cs">Doujinshi</div></div><div id="gdn"><a href="/uploader/U">U</a></div>
                 <div id="gdd"><table><tr><td class="gdt1">Length:</td><td class="gdt2">10 pages</td></tr></table></div>
                 <div id="favoritelink">${favState ? "Folder 0" : "Add to Favorites"}</div>
                 <div id="gdt"><a href="/s/aa11bb22cc/9001-1"><img src="https://s.exhentai.org/t/90/1.jpg" /></a></div><div id="cdiv"></div>`,
        };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const plugin = host.evaluatePluginBundle(code);
  const loginCtx = makeContext({ origin: "https://exhentai.org", scope: "login", credentialAvailable: false });

  // 1. WebCookie login
  const loginRes = normalizeWire(
    await plugin.login.browser.check(
      {
        cookies: {
          cookies: [
            { name: "ipb_member_id", value: "777", sourceUrl: "https://e-hentai.org/" },
            { name: "ipb_pass_hash", value: "abcdef0123456789abcdef0123456789", sourceUrl: "https://e-hentai.org/" },
          ],
        },
      },
      loginCtx,
    ),
  );
  assert.equal(loginRes.type, "success");
  host.credentialState.value = loginRes.value.credential;

  const exCtx = makeContext({ origin: "https://exhentai.org", scope: "account", accountId: "777" });

  // 2. tabCatalog
  const catalog = normalizeWire(await plugin.capabilities.tabCatalog.page({ direction: "refresh", limit: 50, parameters: {} }, exCtx));
  assert.equal(catalog.items[0].timelines.items[2].title.value, "Folder 0 (0)");

  // 3. Bookmark -> updatedPost + 10s cache hit on detail
  const mut = normalizeWire(
    await plugin.capabilities.post.mutate(
      { key: { id: "9001/abcdef1234", host: "exhentai.org" }, action: "Bookmark", parameters: {} },
      exCtx,
    ),
  );
  assert.equal(mut.type, "updatedPost");
  assert.equal(detailFetches, 1);
  const det = normalizeWire(await plugin.capabilities.manga.detail({ key: { id: "9001/abcdef1234", host: "exhentai.org" } }, exCtx));
  assert.equal(detailFetches, 1);
  assert.equal(det.actions[0].active, true);

  // 4. Sad Panda self-heal via HEAD
  host.credentialState.value.igneous = "old_ig";
  sadPandaOnce = true;
  await plugin.capabilities.timeline.page(
    { timelineId: "frontpage", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} },
    exCtx,
  );
  assert.equal(host.credentialState.value.igneous, "healed_ig");

  // 5. Cloudflare ChallengeRequired + sessionChallenge.complete
  cfOnce = true;
  await assert.rejects(
    () =>
      plugin.capabilities.timeline.page(
        { timelineId: "frontpage", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} },
        exCtx,
      ),
    (err) => err.code === "ChallengeRequired" && !("seedCookies" in err.flareError.challenge),
  );
  const cfDone = normalizeWire(
    await plugin.capabilities.sessionChallenge.complete(
      {
        userAgent: "RecoveredUA/1.0",
        cookies: { cookies: [{ name: "cf_clearance", value: "cf_ok_1", sourceUrl: "https://exhentai.org/" }] },
      },
      exCtx,
    ),
  );
  assert.deepEqual(cfDone, { type: "completed" });
  assert.equal(host.credentialState.value.cfClearance, "cf_ok_1");
});
