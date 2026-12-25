import assert from "node:assert/strict";
import test from "node:test";
import { createMockHost, loadTsModule, makeContext, normalizeWire } from "./harness.mjs";

/**
 * Mirrors Flare Host's PluginRichTextV1.validatedHtml() URL validation:
 * every a[href] and img[src] in HTML rich text must resolve to an HTTPS URL without credentials.
 */
function assertHostValidRichTextHtml(html) {
  const attrRe = /<(a|img)\b[^>]*(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const raw = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    const resolved = new URL(raw, "https://plugin.invalid/");
    assert.equal(resolved.protocol, "https:", `Non-HTTPS URL in rich text HTML: ${raw}`);
    assert.equal(resolved.hostname !== "plugin.invalid", true, `Unresolved relative URL in rich text HTML: ${raw}`);
    assert.equal(resolved.username, "", `URL credentials forbidden in rich text HTML: ${raw}`);
    assert.equal(resolved.password, "", `URL credentials forbidden in rich text HTML: ${raw}`);
  }
}

test("Fix #1 (Critical): comment HTML sanitizes http://, mailto:, javascript:, credentials, and relative URLs for Host validatedHtml()", async () => {
  const host = createMockHost();
  const detailMod = await loadTsModule("src/parsers/detail.ts", host);

  const html = `<!doctype html><html><body><div id="cdiv">
    <div class="c1">
      <a name="c501"></a>
      <div class="c2"><div class="c3">Posted on 12 December 2025, 14:30 by: <a href="/uploader/Alice">Alice</a></div></div>
      <div class="c6">
        Check <a href="http://example.org/foo">http link</a>,
        <a href="/g/3001/abcdef1234/">relative gallery</a>,
        <a href="mailto:test@example.org">mail</a>,
        <a href="javascript:alert(1)">xss</a>,
        <a href="https://user:pass@example.org/priv">cred</a>,
        <img src="http://img.example.org/a.png" />,
        <img src="data:image/gif;base64,R0l=" />
      </div>
    </div>
  </div></body></html>`;

  const { comments } = await detailMod.parseGalleryCommentsHtml(html, "https://exhentai.org/g/3001/abcdef1234/");
  const item = normalizeWire(detailMod.mapCommentToTimelineItem(comments[0], "3001", "https://exhentai.org"));

  assertHostValidRichTextHtml(item.post.content.value);
  assert.match(item.post.content.value, /https:\/\/exhentai\.org\/g\/3001\/abcdef1234\//);
  assert.match(item.post.content.value, /https:\/\/example\.org\/foo/);
  assert.doesNotMatch(item.post.content.value, /mailto:/i);
  assert.doesNotMatch(item.post.content.value, /javascript:/i);
  assert.doesNotMatch(item.post.content.value, /user:pass@/i);
  assert.doesNotMatch(item.post.content.value, /data:image/i);
});

test("Fix #2 (Critical): short plain-text gallery/ban errors are classified as NotFound/RateLimited, NOT Sad Panda AuthenticationRequired", async () => {
  let body = "Key missing, or incorrect key provided.";
  let headCalls = 0;
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "validig" },
    httpHandler(req) {
      if (req.method === "HEAD") {
        headCalls += 1;
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: "" };
      }
      return { status: 200, url: req.url, headers: { "content-type": ["text/plain; charset=UTF-8"] }, body };
    },
  });

  const http = await loadTsModule("src/http.ts", host);
  const exCtx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  await assert.rejects(
    () => http.ehRequest(exCtx, { url: "https://exhentai.org/g/999/badtoken/" }),
    (err) => err.isFlareError && err.code === "NotFound",
  );
  assert.equal(headCalls, 0, "Plain-text gallery key error must not trigger Sad Panda HEAD probe");

  body = "Gallery not available.";
  await assert.rejects(
    () => http.ehRequest(exCtx, { url: "https://exhentai.org/g/999/removed/" }),
    (err) => err.isFlareError && err.code === "NotFound",
  );

  body = "Your IP address has been temporarily banned for excessive pageloads which indicates that you are using automated mirroring/harvesting software.";
  await assert.rejects(
    () => http.ehRequest(exCtx, { url: "https://exhentai.org/" }),
    (err) => err.isFlareError && err.code === "RateLimited",
  );
  assert.equal(headCalls, 0);
});

test("Fix #3 (Critical): cache_gallery enforces serialized byte budget (<= 512 KiB) and prunes expired freshDetail", async () => {
  const host = createMockHost();
  const cache = await loadTsModule("src/cache.ts", host);

  // Insert 20 heavy entries (~50 KiB each = ~1 MiB raw) and verify total JSON size stays <= 512 KiB
  const bigThumbs = Array.from({ length: 400 }, (_, idx) => ({
    pageNum: idx + 1,
    ptoken: `aa${String(idx).padStart(8, "0")}`,
    previewUrl: `https://s.exhentai.org/t/00/01/very_long_thumbnail_path_${idx}.jpg`,
  }));
  for (let i = 0; i < 20; i += 1) {
    const key = cache.galleryCacheKey("https://exhentai.org", String(5000 + i), "abcdef1234");
    await cache.upsertGalleryCache(key, () => ({
      totalCount: 400,
      pageSize: 40,
      thumbsByPage: { "0": bigThumbs },
      freshDetailAt: i < 10 ? Date.now() - 60_000 : Date.now(),
      freshDetail: { gid: String(5000 + i), token: "abcdef1234", pad: "x".repeat(5000) },
      updatedAt: 1000 + i,
    }));
  }

  const snap = await host.storage.open("cache_gallery").read();
  const totalBytes = Buffer.byteLength(JSON.stringify(snap.values), "utf8");
  assert.ok(totalBytes <= 512 * 1024, `Expected cache_gallery <= 512 KiB, got ${totalBytes} bytes`);

  // Verify expired freshDetail entries were pruned
  for (const entry of Object.values(snap.values)) {
    if (entry.freshDetailAt !== undefined) {
      assert.ok(Date.now() - entry.freshDetailAt < 10_000, "Expired freshDetail must be pruned");
    }
  }
});

test("Fix #4 (Important): parseGalleryListHtml ignores non-next links inside .searchnav on last page", async () => {
  const host = createMockHost();
  const list = await loadTsModule("src/parsers/list.ts", host);

  const lastPageHtml = `<!doctype html><html><body>
    <div id="nb"></div>
    <div class="searchnav">
      <div><a id="uprev" href="https://e-hentai.org/?prev=3001">Prev</a></div>
      <div><a href="https://e-hentai.org/?next=9999&amp;f_search=other">Jump Control</a></div>
      <div><span>Next &gt;</span></div>
    </div>
    <table class="itg gltc"><tbody>
      <tr>
        <td class="gl1c"><div class="cn">Manga</div></td>
        <td class="gl2c"><div class="glthumb"><img src="https://ehgt.org/t/1.jpg" /></div><div>2025-12-01 10:00</div></td>
        <td class="gl3c"><a href="https://e-hentai.org/g/3001/abcdef1234/"><div class="glink">Last Page Item</div></a></td>
        <td class="gl4c"><div>10 pages</div></td>
      </tr>
    </tbody></table>
  </body></html>`;

  const parsed = normalizeWire(await list.parseGalleryListHtml(lastPageHtml, "https://e-hentai.org/"));
  assert.equal(parsed.nextCursor, null);
  assert.equal(parsed.endReached, true);
});

test("Fix #5 (Important): uncaught host.unavailable in retry/sessionChallenge/auth/gtoken maps cleanly and ExHentai gtoken uses exhentai.org/api.php", async () => {
  // 5a: sessionChallenge.complete catches host.unavailable on ExHentai Sad Panda -> AuthenticationRequired
  const scHost = createMockHost({
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "old" },
    httpHandler() {
      const err = new Error("non-UTF8");
      err.code = "host.unavailable";
      throw err;
    },
  });
  const auth = await loadTsModule("src/auth.ts", scHost);
  await assert.rejects(
    () =>
      auth.sessionChallengeService.complete(
        { cookies: { cookies: [{ name: "cf_clearance", value: "cf1", sourceUrl: "https://exhentai.org/" }] } },
        makeContext({ origin: "https://exhentai.org", scope: "account" }),
      ),
    (err) => err.isFlareError && err.code === "AuthenticationRequired",
  );

  // 5b: ehRequest non-throwing Sad Panda retry catching host.unavailable -> AuthenticationRequired
  let reqIdx = 0;
  const retryHost = createMockHost({
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "old" },
    httpHandler(req) {
      reqIdx += 1;
      if (req.method === "GET" && reqIdx === 1) {
        return { status: 200, url: req.url, headers: { "content-type": ["image/gif"] }, body: "" };
      }
      if (req.method === "HEAD") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"], "set-cookie": ["igneous=newig; path=/"] }, body: "" };
      }
      const err = new Error("non-UTF8 on retry");
      err.code = "host.unavailable";
      throw err;
    },
  });
  const http = await loadTsModule("src/http.ts", retryHost);
  await assert.rejects(
    () => http.ehRequest(makeContext({ origin: "https://exhentai.org", scope: "account" }), { url: "https://exhentai.org/" }),
    (err) => err.isFlareError && err.code === "AuthenticationRequired",
  );

  // 5c: ExHentai /s/ search uses exhentai.org/api.php via ehRequest and maps 429 -> RateLimited
  let gtokenUrl = "";
  const discHost = createMockHost({
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      gtokenUrl = req.url;
      return { status: 429, url: req.url, headers: {}, body: "Rate limited" };
    },
  });
  const disc = await loadTsModule("src/services/discovery.ts", discHost);
  await assert.rejects(
    () =>
      disc.searchService.searchPage(
        { query: "https://exhentai.org/s/aa11bb22cc/3001-5", tabId: "galleries", filterId: "default", page: { direction: "refresh", limit: 25, parameters: {} } },
        makeContext({ origin: "https://exhentai.org", scope: "account" }),
      ),
    (err) => err.isFlareError && err.code === "RateLimited",
  );
  assert.equal(gtokenUrl, "https://exhentai.org/api.php");
});

test("Fix #6 (Important): resolveOriginalRedirect detects HTML 509 body and resolves relative Location redirects", async () => {
  let fullimgMode = "html509";
  const host = createMockHost({
    initialStorage: { options: { loadOriginal: true } },
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      if (req.url.includes("/fullimg/")) {
        if (fullimgMode === "html509") {
          return {
            status: 200,
            url: req.url,
            headers: { "content-type": ["text/html"] },
            body: `<html><body><img src="https://ehgt.org/g/509.gif" /> You have temporarily reached the limit for how many images</body></html>`,
          };
        }
        return {
          status: 302,
          url: req.url,
          headers: { location: ["/fullimg-resolved/001.png"] },
          body: "",
        };
      }
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<div id="i3"><img id="img" src="https://hath1.hath.network:1234/h/a.jpg" /></div>
               <div id="i7"><a href="https://exhentai.org/fullimg/3001/1/hash/001.png">orig</a></div>`,
      };
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });
  const token = JSON.stringify({ m: "std", gid: "3001", token: "abcdef1234", p: 1, pt: "aa11bb22cc" });

  // HTML 509 on fullimg must throw RateLimited, NOT silently fall back!
  await assert.rejects(
    () =>
      mangaMod.mangaService.pageImage(
        { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: token, attempt: 0, reason: "initial" },
        ctx,
      ),
    (err) => err.isFlareError && err.code === "RateLimited",
  );

  // Relative Location resolves against origin
  fullimgMode = "relative";
  const resolved = normalizeWire(
    await mangaMod.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: token, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(resolved.url, "https://exhentai.org/fullimg-resolved/001.png");
});

test("Fix #7 (Important): isValidCookieValue rejects semicolons, quotes, whitespace, control chars, and >8192 length", async () => {
  const host = createMockHost();
  const http = await loadTsModule("src/http.ts", host);
  const auth = await loadTsModule("src/auth.ts", host);

  assert.equal(http.isValidCookieValue("igneous", 'bad;value'), false);
  assert.equal(http.isValidCookieValue("igneous", '"quoted"'), false);
  assert.equal(http.isValidCookieValue("igneous", "with space"), false);
  assert.equal(http.isValidCookieValue("igneous", "ctrl\r\nval"), false);
  assert.equal(http.isValidCookieValue("igneous", "a".repeat(8193)), false);
  assert.equal(http.isValidCookieValue("igneous", "valid_cookie-123.abc"), true);

  await assert.rejects(
    () =>
      auth.authLoginHandlers.cookie.begin(
        { values: { ipb_member_id: "123456", ipb_pass_hash: "bad;hash" } },
        makeContext({ origin: "https://e-hentai.org", scope: "login", credentialAvailable: false }),
      ),
    (err) => err.isFlareError && err.code === "Validation",
  );
});

test("Fix #8 (Important): verifyAndBuildLoginSuccess handles exCheck.isCloudflare and pickCookie skips deleted/mystery duplicates", async () => {
  let headCount = 0;
  const host = createMockHost({
    httpHandler(req) {
      if (req.url === "https://e-hentai.org/uconfig.php") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="nb"></div><form id="uconfig"></form>` };
      }
      if (req.url.startsWith("https://forums.e-hentai.org/")) {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="profilename">Alice</div>` };
      }
      if (req.method === "HEAD" && req.url === "https://exhentai.org/") {
        headCount += 1;
        if (headCount === 1) {
          return { status: 403, url: req.url, headers: { "cf-mitigated": ["challenge"] }, body: "" };
        }
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: "" };
      }
      return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="nb"></div>` };
    },
  });

  const auth = await loadTsModule("src/auth.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "login", credentialAvailable: false });

  // Duplicate deleted/mystery cookie preceding a valid cookie must NOT trap check() in pending!
  // And Cloudflare on exCheck HEAD must throw RateLimited (not misleading Remote exAccessDenied)!
  await assert.rejects(
    () =>
      auth.authLoginHandlers.browser.check(
        {
          cookies: {
            cookies: [
              { name: "ipb_member_id", value: "0", sourceUrl: "https://e-hentai.org/" },
              { name: "ipb_member_id", value: "123456", sourceUrl: "https://e-hentai.org/" },
              { name: "ipb_pass_hash", value: "deleted", sourceUrl: "https://e-hentai.org/" },
              { name: "ipb_pass_hash", value: "abcdef0123456789abcdef0123456789", sourceUrl: "https://e-hentai.org/" },
              { name: "igneous", value: "mystery", sourceUrl: "https://exhentai.org/" },
              { name: "igneous", value: "good_ig", sourceUrl: "https://exhentai.org/" },
            ],
          },
        },
        ctx,
      ),
    (err) => err.isFlareError && err.code === "RateLimited",
  );
});

test("Fix #9 (Important): #gnd newer versions decode HTML entities and support single-quoted href", async () => {
  const host = createMockHost();
  const detailMod = await loadTsModule("src/parsers/detail.ts", host);

  const html = `<!doctype html><html><body>
    <div id="nb"></div>
    <h1 id="gn">Base Title</h1>
    <div id="gdc"><div class="cs">Manga</div></div>
    <div id="gdd"><table><tr><td class="gdt1">Length:</td><td class="gdt2">10 pages</td></tr></table></div>
    <div id="gnd">
      <a href='https://e-hentai.org/g/9002/1122334455/'>Vol. 2 &amp; Bonus &#39;Special&#39;</a>, added 2025-12-20 11:00<br />
    </div>
    <div id="gdt"><a href="https://e-hentai.org/s/aa11bb22cc/9001-1"><img src="https://ehgt.org/t/1.jpg" /></a></div>
    <div id="cdiv"></div>
  </body></html>`;

  const parsed = normalizeWire(await detailMod.parseGalleryDetailHtml(html, "9001", "abcdef1234", "https://e-hentai.org/g/9001/abcdef1234/"));
  assert.equal(parsed.newerVersions.length, 1);
  assert.equal(parsed.newerVersions[0].gid, "9002");
  assert.equal(parsed.newerVersions[0].title, "Vol. 2 & Bonus 'Special'");
});

test("Fix #10 (Important): loadMpvData propagates ChallengeRequired/AuthenticationRequired and MPV pageImage reuses refreshed cached mpvKey", async () => {
  let mpvCalls = 0;
  let forceCf = false;
  const host = createMockHost({
    initialStorage: { options: { useMpv: true } },
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      if (req.url.includes("/mpv/")) {
        mpvCalls += 1;
        if (forceCf) {
          return { status: 403, url: req.url, headers: { "cf-mitigated": ["challenge"] }, body: "/cdn-cgi/challenge-platform" };
        }
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: `<html><body><script>var mpvkey="mk_fresh";var imagelist=[{"n":"1.jpg","k":"k1"},{"n":"2.jpg","k":"k2"}];</script></body></html>`,
        };
      }
      if (req.url === "https://exhentai.org/api.php") {
        if (req.body.value.mpvkey === "mk_old") {
          return { status: 200, url: req.url, headers: { "content-type": ["application/json"] }, body: JSON.stringify({ error: "Expired mpvkey" }) };
        }
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["application/json"] },
          body: JSON.stringify({ i: `https://hath.network:1234/p${req.body.value.page}.jpg`, s: "nl1" }),
        };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  // Page 1 has stale mk_old -> refreshes mpvkey once -> succeeds
  const tok1 = JSON.stringify({ m: "mpv", gid: "3001", token: "abcdef1234", p: 1, k: "k1", mk: "mk_old" });
  const tok2 = JSON.stringify({ m: "mpv", gid: "3001", token: "abcdef1234", p: 2, k: "k2", mk: "mk_old" });

  const r1 = normalizeWire(
    await mangaMod.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: tok1, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(r1.url, "https://hath.network:1234/p1.jpg");
  assert.equal(mpvCalls, 1);

  // Page 2 ALSO carries immutable mk_old in pageToken -> must reuse cached mk_fresh with 0 extra /mpv/ fetches!
  const r2 = normalizeWire(
    await mangaMod.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "2", pageToken: tok2, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(r2.url, "https://hath.network:1234/p2.jpg");
  assert.equal(mpvCalls, 1, "Subsequent MPV pages must reuse refreshed cached mpvKey");

  // Cloudflare on /mpv/ during pages() must propagate ChallengeRequired (not silently swallow!)
  await host.storage.open("cache_gallery").write({ remove: ["exhentai.org:3001:abcdef1234"] });
  forceCf = true;
  await assert.rejects(
    () =>
      mangaMod.mangaService.pages(
        { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", offset: 0, limit: 20 },
        ctx,
      ),
    (err) => err.isFlareError && err.code === "ChallengeRequired",
  );
});
