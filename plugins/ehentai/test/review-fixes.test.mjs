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

test("Fix #11 (Live bug): manga.pages and comments never send nw=session in query (relies on Cookie nw=1) and validates actual pageNum offset", async () => {
  const seenUrls = [];
  const host = createMockHost({
    initialStorage: { options: { bypassContentWarning: true } },
    initialCredential: { memberId: "123", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      seenUrls.push(req.url);
      // Verify Cookie nw=1 is always sent when bypassContentWarning=true
      const hasNwCookie = (req.cookies || []).some((c) => c.name === "nw" && c.value === "1");
      assert.equal(hasNwCookie, true, "Cookie nw=1 must be attached");

      // Mirror real E-Hentai server: any ?nw=session strips ?p=N / ?hc=1 and returns page 0 (1..240)!
      const strippedToPage0 = req.url.includes("nw=session");
      const pMatch = /[?&]p=(\d+)/.exec(req.url);
      const pageIdx = strippedToPage0 ? 0 : pMatch ? Number(pMatch[1]) : 0;

      const totalCount = 260;
      const pageSize = 240;
      const start = pageIdx * pageSize + 1;
      const end = Math.min(totalCount, start + pageSize - 1);
      const thumbs = [];
      for (let p = start; p <= end; p += 1) {
        const pt = `aa${String(p).padStart(8, "0")}`;
        thumbs.push(`<a href="https://e-hentai.org/s/${pt}/4431278-${p}"><div style="background:url(https://ehgt.org/m/s.jpg) 0 0"></div></a>`);
      }
      return {
        status: 200,
        url: strippedToPage0 ? "https://e-hentai.org/g/4431278/68338b5fc0/" : req.url,
        headers: { "content-type": ["text/html"] },
        body: `<!doctype html><html><body>
          <div id="nb"></div>
          <h1 id="gn">Long Gallery 260P</h1>
          <div id="gdc"><div class="cs">Doujinshi</div></div>
          <div id="gdd"><table><tr><td class="gdt1">Length:</td><td class="gdt2">${totalCount} pages</td></tr></table></div>
          <div id="gdt">${thumbs.join("")}</div>
          <div id="cdiv"><div class="c1"><a name="c1"></a><div class="c2"><div class="c3">Posted on 12 December 2025, 14:30 by: <a href="/uploader/U">U</a></div></div><div class="c6">Hi</div></div><div id="chd"><a href="/g/4431278/68338b5fc0/?hc=1">Show all comments</a></div></div>
        </body></html>`,
      };
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://e-hentai.org", scope: "account" });
  const key = { id: "4431278/68338b5fc0", host: "e-hentai.org" };

  // Page 0: indices 0..239 -> ids "1".."240"
  const chunk0 = normalizeWire(await mangaMod.mangaService.pages({ key, chapterId: key.id, offset: 0, limit: 240 }, ctx));
  assert.equal(chunk0.offset, 0);
  assert.equal(chunk0.totalCount, 260);
  assert.equal(chunk0.pages.length, 240);
  assert.equal(chunk0.pages[0].id, "1");
  assert.equal(chunk0.pages[239].id, "240");

  // Page 1 (index 240): MUST return offset 240 with ids "241".."260", NEVER duplicate id "1"!
  const chunk1 = normalizeWire(await mangaMod.mangaService.pages({ key, chapterId: key.id, offset: 240, limit: 40 }, ctx));
  assert.equal(chunk1.offset, 240);
  assert.equal(chunk1.totalCount, 260);
  assert.equal(chunk1.pages.length, 20);
  assert.equal(chunk1.pages[0].id, "241");
  assert.equal(chunk1.pages[19].id, "260");

  // Comments ?hc=1 must also never append nw=session
  await mangaMod.mangaService.comments({ key, page: { direction: "refresh", limit: 50, parameters: {} } }, ctx);
  for (const u of seenUrls) {
    assert.equal(u.includes("nw=session"), false, `URL must not contain nw=session (causes 302 strip): ${u}`);
  }
});

test("Fix #11b (Defense-in-depth): manga.pages recalibrates if cached pageSize drifted and rejects out-of-range server redirect", async () => {
  let forceWrongPage = false;
  const host = createMockHost({
    initialStorage: {
      options: { bypassContentWarning: true },
      cache_gallery: {
        // Stale cache claims pageSize=20, but server actually renders 40 thumbs per page!
        "e-hentai.org:9900:abcdef1234": {
          totalCount: 60,
          pageSize: 20,
          thumbsByPage: {
            "0": Array.from({ length: 20 }, (_, i) => ({
              pageNum: i + 1,
              ptoken: `aa${String(i + 1).padStart(8, "0")}`,
              previewUrl: null,
            })),
          },
          updatedAt: Date.now(),
        },
      },
    },
    httpHandler(req) {
      const pMatch = /[?&]p=(\d+)/.exec(req.url);
      const pageIdx = forceWrongPage ? 0 : pMatch ? Number(pMatch[1]) : 0;
      const start = pageIdx * 40 + 1;
      const end = Math.min(60, start + 39);
      const thumbs = [];
      for (let p = start; p <= end; p += 1) {
        const pt = `bb${String(p).padStart(8, "0")}`;
        thumbs.push(`<a href="https://e-hentai.org/s/${pt}/9900-${p}"><div style="background:url(https://ehgt.org/m/s.jpg) 0 0"></div></a>`);
      }
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: `<!doctype html><html><body>
          <div id="nb"></div><h1 id="gn">Drifted</h1><div id="gdc"><div class="cs">Manga</div></div>
          <div id="gdd"><table><tr><td class="gdt1">Length:</td><td class="gdt2">60 pages</td></tr></table></div>
          <div id="gdt">${thumbs.join("")}</div><div id="cdiv"></div>
        </body></html>`,
      };
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://e-hentai.org", scope: "guest", credentialAvailable: false });
  const key = { id: "9900/abcdef1234", host: "e-hentai.org" };

  // Request offset 45: stale cache computes p=2 (returns 0 thumbs or wrong range), recalibrates pageSize=40 -> fetches p=1 -> offset 40, ids 41..60!
  const chunk = normalizeWire(await mangaMod.mangaService.pages({ key, chapterId: key.id, offset: 45, limit: 20 }, ctx));
  assert.equal(chunk.offset, 40);
  assert.equal(chunk.pages[0].id, "41");
  assert.equal(chunk.pages[chunk.pages.length - 1].id, "60");

  // If server truly returns page 0 (1..40) when requesting offset 45, throw InvalidResponse instead of emitting duplicate id '1' at offset 40!
  await host.storage.open("cache_gallery").write({ remove: ["e-hentai.org:9900:abcdef1234"] });
  forceWrongPage = true;
  await assert.rejects(
    () => mangaMod.mangaService.pages({ key, chapterId: key.id, offset: 45, limit: 20 }, ctx),
    (err) => err.isFlareError && err.code === "InvalidResponse",
  );
});

test("Fix #12 (Live bug): sanitizeCommentHtml strips Ksoup pretty-print newlines around <br> so Host RichText renders exact single line breaks", async () => {
  const host = createMockHost();
  const detailMod = await loadTsModule("src/parsers/detail.ts", host);

  // Exact string emitted by Flare Host PluginHtmlExtractorV1 (Ksoup element.html() with prettyPrint=true)
  // for real E-Hentai `.c6`: `Line 1<br />Line 2<br /><br />Line 3<br /><img src="..." /><br />Line 4`
  const ksoupExtracted =
    'Line 1\n<br>\nLine 2\n<br>\n<br>\nLine 3\n<br>\n<img src="https://ehgt.org/w/a.webp">\n<br>\nLine 4';
  const cleaned = detailMod.sanitizeCommentHtml(ksoupExtracted, "https://e-hentai.org");
  assert.equal(
    cleaned,
    'Line 1<br />Line 2<br /><br />Line 3<br /><img src="https://ehgt.org/w/a.webp" /><br />Line 4',
  );
  assert.equal(cleaned.includes("\n"), false, "Sanitized comment HTML must contain zero raw newlines");

  // Nested inline tag indentation (`\n <br>`) emitted by Ksoup pretty-printer
  const nestedKsoup = "<strong>Line 1\n <br>Line 2</strong>\n<br>\nLine 3";
  assert.equal(
    detailMod.sanitizeCommentHtml(nestedKsoup, "https://e-hentai.org"),
    "<strong>Line 1<br />Line 2</strong><br />Line 3",
  );

  // Block tags, raw text newlines, and stray leading/trailing <br>
  assert.equal(
    detailMod.sanitizeCommentHtml("<p>Para 1</p>\n<p>Para 2</p>", "https://e-hentai.org"),
    "<p>Para 1</p><p>Para 2</p>",
  );
  assert.equal(
    detailMod.sanitizeCommentHtml("Hello\r\nworld", "https://e-hentai.org"),
    "Hello world",
  );
  assert.equal(
    detailMod.sanitizeCommentHtml("\n<br>\nLeading &amp; trailing\n<br>\n<br>\n", "https://e-hentai.org"),
    "Leading &amp; trailing",
  );

  // Verify mapped TimelineItem preserves exact 1-to-1 line break count when rendered by Flare HtmlRenderRunMapper
  // (where TextNode uses getWholeText() and <br> appends "\n")
  const item = normalizeWire(
    detailMod.mapCommentToTimelineItem(
      {
        id: "c1",
        author: "Tester",
        postedAt: "2025-12-12T14:30:00Z",
        score: "+5",
        isUploader: false,
        bodyHtml: "[汉化组]\n<br>\n第一行\n<br>\n<br>\n第二段",
      },
      "4412011",
      "https://e-hentai.org",
    ),
  );
  assert.equal(item.post.content.format, "html");
  assert.equal(item.post.content.value, "[汉化组]<br />第一行<br /><br />第二段");
});
