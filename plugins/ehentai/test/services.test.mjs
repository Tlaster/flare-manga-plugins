import assert from "node:assert/strict";
import test from "node:test";
import { createMockHost, loadTsModule, makeContext, normalizeWire } from "./harness.mjs";

function makeListHtml(gid, title, nextHref, extra = "") {
  return `<!doctype html><html><body>
    <div id="nb"><a href="/">Front Page</a></div>
    ${extra}
    ${nextHref ? `<div class="searchnav"><div><a id="unext" href="${nextHref}">Next &gt;</a></div></div>` : ""}
    <table class="itg gltc"><tbody>
      <tr>
        <td class="gl1c"><div class="cn ct2">Doujinshi</div></td>
        <td class="gl2c"><div class="glthumb"><div><img src="https://ehgt.org/t/${gid}/cover.jpg" /></div></div><div><div>2025-12-01 10:00</div><div class="ir" style="background-position:0px -1px"></div></div></td>
        <td class="gl3c"><a href="https://e-hentai.org/g/${gid}/abcdef1234/"><div class="glink">${title}</div></a></td>
        <td class="gl4c"><div><a href="/uploader/Alice">Alice</a></div><div>24 pages</div></td>
      </tr>
    </tbody></table>
  </body></html>`;
}

function makeDetailHtml(gid, title) {
  return `<!doctype html><html><body>
    <div id="nb"></div>
    <div id="gd1"><div style="background:url(https://ehgt.org/t/${gid}/cover.jpg)"></div></div>
    <h1 id="gn">${title}</h1>
    <h1 id="gj">${title} JP</h1>
    <div id="gdc"><div class="cs ct2">Doujinshi</div></div>
    <div id="gdn"><a href="/uploader/Alice">Alice</a></div>
    <div id="gdd"><table>
      <tr><td class="gdt1">Posted:</td><td class="gdt2">2025-12-01 10:00</td></tr>
      <tr><td class="gdt1">Length:</td><td class="gdt2">20 pages</td></tr>
    </table></div>
    <div id="rating_label">Average: 4.50</div>
    <div id="favoritelink">Add to Favorites</div>
    <div id="gdt"><a href="/s/aa11bb22cc/${gid}-1"><img src="https://ehgt.org/t/p1.jpg" /></a></div>
    <div id="cdiv"></div>
  </body></html>`;
}

const FAVS_BLOCK = `<div class="nosel">
  <div class="fp"><div>10</div><div class="i"></div><div>My Doujin</div></div>
  <div class="fp"><div>4</div><div class="i"></div><div>My Manga</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 2</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 3</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 4</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 5</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 6</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 7</div></div>
  <div class="fp"><div>0</div><div class="i"></div><div>Slot 8</div></div>
  <div class="fp"><div>2</div><div class="i"></div><div>Archive</div></div>
  <div class="fp fps">Show All Favorites</div>
</div>`;

test("Review Focus #2: timeline.page handles frontpage f_cats, toplist cross-origin host rewrite, and compound favorites cursor", async () => {
  const host = createMockHost({
    initialStorage: { options: { excludedCats: 128, defaultToplistPeriod: "15" } },
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1", username: "Alice" },
    httpHandler(req) {
      if (req.url.startsWith("https://e-hentai.org/toplist.php")) {
        const ptt = `<table class="ptt"><tbody><tr><td><a href="?tl=15&amp;p=1">&gt;</a></td></tr></tbody></table>`;
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeListHtml("7001", "Top One", null, ptt) };
      }
      if (req.url.startsWith("https://exhentai.org/favorites.php")) {
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: makeListHtml("3001", "Fav One", "https://exhentai.org/favorites.php?next=3001-1700000000", FAVS_BLOCK),
        };
      }
      if (req.url.startsWith("https://exhentai.org/popular")) {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeListHtml("8001", "Pop One", null) };
      }
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["text/html"] },
        body: makeListHtml("9001", "Front One", "https://exhentai.org/?next=9001"),
      };
    },
  });

  const disc = await loadTsModule("src/services/discovery.ts", host);
  const exCtx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  // Frontpage passes excludedCats
  const fp = normalizeWire(
    await disc.timelineService.page({ timelineId: "frontpage", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} }, exCtx),
  );
  assert.equal(fp.items.length, 1);
  assert.equal(fp.olderCursor, "9001");
  assert.equal(host.httpLog[0].url, "https://exhentai.org/?f_cats=128");

  // Toplist on ExHentai account hits e-hentai.org/toplist.php and rewrites key.host -> exhentai.org!
  const top = normalizeWire(
    await disc.timelineService.page({ timelineId: "toplist", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} }, exCtx),
  );
  assert.equal(host.httpLog[1].url, "https://e-hentai.org/toplist.php?tl=15&p=0");
  assert.equal(top.items[0].post.key.host, "exhentai.org");
  assert.equal(top.olderCursor, "1");

  // Next toplist page requests p=1
  await disc.timelineService.page({ timelineId: "toplist", page: { direction: "older", limit: 25, cursor: "1", parameters: {} }, parameters: {} }, exCtx);
  assert.equal(host.httpLog[2].url, "https://e-hentai.org/toplist.php?tl=15&p=1");

  // Favorites preserves compound cursor verbatim
  const favPage1 = normalizeWire(
    await disc.timelineService.page({ timelineId: "favorites", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} }, exCtx),
  );
  assert.equal(favPage1.olderCursor, "3001-1700000000");
  await disc.timelineService.page({ timelineId: "favorites", page: { direction: "older", limit: 25, cursor: "3001-1700000000", parameters: {} }, parameters: {} }, exCtx);
  assert.equal(host.httpLog[4].url, "https://exhentai.org/favorites.php?next=3001-1700000000");

  // Popular ends immediately
  const pop = normalizeWire(
    await disc.timelineService.page({ timelineId: "popular", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} }, exCtx),
  );
  assert.equal(pop.endReached, true);
});

test("tabCatalog.page exposes live 10 custom favorites, toplists, and categories, with graceful fallback", async () => {
  let failFavs = false;
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      if (failFavs) return { status: 500, url: req.url, headers: {}, body: "err" };
      return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeListHtml("3001", "Fav", null, FAVS_BLOCK) };
    },
  });

  const disc = await loadTsModule("src/services/discovery.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  const catalog = normalizeWire(await disc.tabCatalogService.page({ direction: "refresh", limit: 50, parameters: {} }, ctx));
  assert.equal(catalog.items.length, 3);
  const accountTimelines = catalog.items[0].timelines.items;
  // All Favorites + Watched + 10 fav slots = 12 entries
  assert.equal(accountTimelines.length, 12);
  assert.equal(accountTimelines[2].id, "fav_0");
  assert.equal(accountTimelines[2].title.value, "My Doujin (10)");
  assert.equal(accountTimelines[11].title.value, "Archive (2)");

  // Cached into cache_favnames
  const cached = await host.storage.open("cache_favnames").read();
  assert.equal(cached.values["exhentai.org:123456"].names[0], "My Doujin");

  // Transient error falls back cleanly (reads cache or defaults)
  failFavs = true;
  const fallbackCatalog = normalizeWire(await disc.tabCatalogService.page({ direction: "refresh", limit: 50, parameters: {} }, ctx));
  assert.equal(fallbackCatalog.items[0].timelines.items.length, 12);
});

test("timelinePage, searchPage (direct /g/, /s/ gtoken, filters, uploaders), and profile routing work cleanly", async () => {
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", username: "Alice" },
    httpHandler(req) {
      if (req.url === "https://api.e-hentai.org/api.php" && req.method === "POST") {
        assert.deepEqual(req.body.value, { method: "gtoken", pagelist: [[3001, "aa11bb22cc", 5]] });
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["application/json"] },
          body: JSON.stringify({ tokenlist: [{ gid: 3001, token: "abcdef1234" }] }),
        };
      }
      if (req.url.includes("/g/3001/abcdef1234/")) {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeDetailHtml("3001", "Direct Hit") };
      }
      return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeListHtml("5001", "Search Hit", null) };
    },
  });

  const disc = await loadTsModule("src/services/discovery.ts", host);
  const ctx = makeContext({ origin: "https://e-hentai.org", scope: "account" });

  // timelinePage tag with space -> properly quoted
  await disc.timelinePageService.load(
    { pageId: "tag", page: { direction: "refresh", limit: 25, parameters: { namespace: "female", tag: "sole female" } } },
    ctx,
  );
  assert.equal(
    host.httpLog[0].url,
    `https://e-hentai.org/?f_search=${encodeURIComponent('female:"sole female$"')}`,
  );

  // searchPage direct /g/ URL
  const directG = normalizeWire(
    await disc.searchService.searchPage(
      { query: "https://exhentai.org/g/3001/abcdef1234/", tabId: "galleries", filterId: "default", page: { direction: "refresh", limit: 25, parameters: {} } },
      ctx,
    ),
  );
  assert.equal(directG.items.length, 1);
  assert.equal(directG.items[0].post.key.id, "3001/abcdef1234");
  assert.equal(directG.endReached, true);

  // searchPage direct /s/ URL via gtoken API
  const directS = normalizeWire(
    await disc.searchService.searchPage(
      { query: "https://e-hentai.org/s/aa11bb22cc/3001-5", tabId: "galleries", filterId: "default", page: { direction: "refresh", limit: 25, parameters: {} } },
      ctx,
    ),
  );
  assert.equal(directS.items.length, 1);
  assert.equal(directS.items[0].post.key.id, "3001/abcdef1234");

  // searchPage category filter doujinshi -> f_cats = 1023 ^ 2 = 1021
  await disc.searchService.searchPage(
    { query: "touhou", tabId: "galleries", filterId: "doujinshi", page: { direction: "refresh", limit: 25, parameters: {} } },
    ctx,
  );
  assert.equal(host.httpLog[host.httpLog.length - 1].url, "https://e-hentai.org/?f_search=touhou&f_cats=1021");

  // searchPage uploaders tab
  const upSearch = normalizeWire(
    await disc.searchService.searchPage(
      { query: "Bob", tabId: "uploaders", page: { direction: "refresh", limit: 25, parameters: {} } },
      ctx,
    ),
  );
  assert.equal(upSearch.items[0].key.id, "uploader:Bob");

  // profile byId self vs uploader
  const selfProf = normalizeWire(await disc.profileService.byId({ key: { id: "123456", host: "e-hentai.org" } }, ctx));
  assert.equal(selfProf.key.id, "123456");
  assert.equal(selfProf.displayName, "Alice");

  const upProf = normalizeWire(await disc.profileService.byId({ key: { id: "uploader:Bob", host: "e-hentai.org" } }, ctx));
  assert.equal(upProf.key.id, "uploader:Bob");
  assert.equal(upProf.handle, "Bob");

  // profile.timeline routes favorites & watched
  await disc.profileService.timeline(
    { profile: { id: "123456", host: "e-hentai.org" }, tabId: "watched", page: { direction: "refresh", limit: 25, parameters: {} }, parameters: {} },
    ctx,
  );
  assert.equal(host.httpLog[host.httpLog.length - 1].url, "https://e-hentai.org/watched");
});

import { createSharedStorage } from "./harness.mjs";

function makeGalleryPageHtml(gid, token, totalCount, pageIndex, pageSize, opts = {}) {
  const start = pageIndex * pageSize + 1;
  const end = Math.min(totalCount, start + pageSize - 1);
  const thumbs = [];
  for (let p = start; p <= end; p += 1) {
    const pt = `aa${String(p).padStart(8, "0")}`;
    if (opts.sprite) {
      thumbs.push(
        `<a href="https://exhentai.org/s/${pt}/${gid}-${p}"><div title="Page ${p}: ${p}.jpg" style="width:200px;height:280px;background:transparent url(https://s.exhentai.org/m/${gid}/sheet${pageIndex}.jpg) -${(p - start) * 200}px 0 no-repeat"></div></a>`,
      );
    } else {
      thumbs.push(
        `<a href="https://exhentai.org/s/${pt}/${gid}-${p}"><img alt="${p}" src="https://s.exhentai.org/t/${gid}/p${p}.jpg" /></a>`,
      );
    }
  }
  const favHtml = opts.favorited
    ? `<div id="fav"><div class="i" style="background-position:0px -21px"></div><a id="favoritelink" href="#">My Doujin</a></div>`
    : `<div id="fav"><a id="favoritelink" href="#">Add to Favorites</a></div>`;
  const commentsHtml = opts.withComments
    ? `<div id="cdiv">
        <div class="c1"><a name="c101"></a><div class="c2"><div class="c3">Posted on 12 December 2025, 14:30 by: <a href="/uploader/Alice">Alice</a></div><div class="c4">Uploader</div><div class="c5"><span>+5</span></div></div><div class="c6">First comment</div></div>
        ${opts.hasMoreComments ? `<div id="chd"><a href="/g/${gid}/${token}/?hc=1#comments">Show all comments</a></div>` : ""}
      </div>`
    : `<div id="cdiv"></div>`;

  return `<!doctype html><html><body>
    <div id="nb"></div>
    <div id="gd1"><div style="background:url(https://s.exhentai.org/t/${gid}/cover.jpg)"></div></div>
    <h1 id="gn">Gallery ${gid}</h1>
    <h1 id="gj">ギャラリー ${gid}</h1>
    <div id="gdc"><div class="cs ct2">Doujinshi</div></div>
    <div id="gdn"><a href="/uploader/Alice">Alice</a></div>
    <div id="gdd"><table>
      <tr><td class="gdt1">Posted:</td><td class="gdt2">2025-12-01 10:00</td></tr>
      <tr><td class="gdt1">Length:</td><td class="gdt2">${totalCount} pages</td></tr>
      <tr><td class="gdt1">Favorited:</td><td class="gdt2">${opts.favorited ? "101 times" : "100 times"}</td></tr>
    </table></div>
    <div id="rating_label">Average: 4.50</div>
    ${favHtml}
    <div id="gdt">${thumbs.join("")}</div>
    ${commentsHtml}
  </body></html>`;
}

test("Review Focus #5: manga.pages Range mode omits endReached, supports 20/40 pageSize, sprite vs standalone previewUrl, and MPV fallback", async () => {
  let mpvAvailable = false;
  const host = createMockHost({
    initialStorage: { options: { useMpv: false } },
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      if (req.url.includes("/mpv/5001/abcdef1234/")) {
        if (!mpvAvailable) {
          return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: "<html><body><div id='nb'></div>No MPV perk</body></html>" };
        }
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: `<html><body><script>var mpvkey="mk99";var imagelist=[{"n":"1.jpg","k":"k1"},{"n":"2.jpg","k":"k2"},{"n":"3.jpg","k":"k3"}];</script></body></html>`,
        };
      }
      if (req.url.includes("/g/4001/1111111111/")) {
        const p = Number((/p=(\d+)/.exec(req.url) || [])[1] || 0);
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeGalleryPageHtml("4001", "1111111111", 45, p, 20, { sprite: true }) };
      }
      if (req.url.includes("/g/5001/abcdef1234/")) {
        const p = Number((/p=(\d+)/.exec(req.url) || [])[1] || 0);
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: makeGalleryPageHtml("5001", "abcdef1234", 95, p, 40, { sprite: false }) };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  // 20-per-page sprite gallery (45 total): offset 0 -> chunk 0..19; offset 25 -> chunk 20..39
  const chunk0 = normalizeWire(
    await mangaMod.mangaService.pages({ key: { id: "4001/1111111111", host: "exhentai.org" }, chapterId: "4001/1111111111", offset: 0, limit: 20 }, ctx),
  );
  assert.equal(chunk0.offset, 0);
  assert.equal(chunk0.totalCount, 45);
  assert.equal("endReached" in chunk0, false);
  assert.equal(chunk0.pages.length, 20);
  assert.equal(chunk0.pages[0].id, "1");
  assert.equal("previewUrl" in chunk0.pages[0], false);

  const chunk1 = normalizeWire(
    await mangaMod.mangaService.pages({ key: { id: "4001/1111111111", host: "exhentai.org" }, chapterId: "4001/1111111111", offset: 25, limit: 20 }, ctx),
  );
  assert.equal(chunk1.offset, 20);
  assert.equal(chunk1.totalCount, 45);
  assert.equal("endReached" in chunk1, false);
  assert.equal(chunk1.pages[0].id, "21");

  // 40-per-page standalone thumb gallery with useMpv: true -> falls back gracefully when MPV unavailable
  await host.storage.open("options").write({ set: { useMpv: true } });
  const fallbackChunk = normalizeWire(
    await mangaMod.mangaService.pages({ key: { id: "5001/abcdef1234", host: "exhentai.org" }, chapterId: "5001/abcdef1234", offset: 0, limit: 40 }, ctx),
  );
  assert.equal(fallbackChunk.totalCount, 95);
  assert.equal(fallbackChunk.pages.length, 40);
  assert.equal("endReached" in fallbackChunk, false);
  assert.equal(fallbackChunk.pages[0].previewUrl, "https://s.exhentai.org/t/5001/p1.jpg");
  assert.match(fallbackChunk.pages[0].customHeaders.Cookie, /igneous=ig1/);

  // Clear cache and enable MPV -> succeeds via MPV
  await host.storage.open("cache_gallery").write({ remove: ["exhentai.org:5001:abcdef1234"] });
  mpvAvailable = true;
  const mpvChunk = normalizeWire(
    await mangaMod.mangaService.pages({ key: { id: "5001/abcdef1234", host: "exhentai.org" }, chapterId: "5001/abcdef1234", offset: 0, limit: 20 }, ctx),
  );
  assert.equal(mpvChunk.totalCount, 3);
  assert.equal("endReached" in mpvChunk, false);
  assert.equal(JSON.parse(mpvChunk.pages[0].pageToken).m, "mpv");
});

test("Review Focus #3: manga.pageImage coordinates ?nl= retry across isolated worker VMs, resolves fullimg via manual 302, handles 509 & MPV", async () => {
  const shared = createSharedStorage({ options: { loadOriginal: false, useMpv: false } });
  const credState = {
    value: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    revision: 1,
  };
  let pageReqUrls = [];
  let force509 = false;
  let fullImgFail = false;

  const httpHandler = (req) => {
    pageReqUrls.push(req.url);
    if (req.url.includes("/fullimg/")) {
      if (fullImgFail) return { status: 500, url: req.url, headers: {}, body: "fail" };
      return {
        status: 302,
        url: req.url,
        headers: { location: ["https://orig.hath.network:55555/h/orig/001.png"] },
        body: "",
      };
    }
    if (req.url === "https://exhentai.org/api.php" && req.method === "POST") {
      return {
        status: 200,
        url: req.url,
        headers: { "content-type": ["application/json"] },
        body: JSON.stringify({
          i: req.body.value.nl ? "https://node2.hath.network:1234/img2.jpg" : "https://node1.hath.network:1234/img1.jpg",
          lf: "fullimg/3001/1/hash/001.png",
          s: "mpv-nl-2",
        }),
      };
    }
    if (force509) {
      return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: `<div id="i3"><img id="img" src="https://ehgt.org/g/509.gif" /></div>` };
    }
    const isReload = req.url.includes("nl=nl-step-1");
    return {
      status: 200,
      url: req.url,
      headers: { "content-type": ["text/html"] },
      body: `<div id="i3"><img id="img" src="${isReload ? "https://hath2.hath.network:44321/h/b.jpg" : "https://hath1.hath.network:44321/h/a.jpg"}" /></div>
             <div id="i6"><a id="loadfail" onclick="return nl('${isReload ? "nl-step-2" : "nl-step-1"}')">fail</a></div>
             <div id="i7"><a href="https://exhentai.org/fullimg/3001/1/hash/001.png">orig</a></div>`,
    };
  };

  const vm1 = createMockHost({ storage: shared, credentialState: credState, httpHandler });
  const vm2 = createMockHost({ storage: shared, credentialState: credState, httpHandler });
  const mangaVm1 = await loadTsModule("src/services/manga.ts", vm1);
  const mangaVm2 = await loadTsModule("src/services/manga.ts", vm2);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });
  const stdToken = JSON.stringify({ m: "std", gid: "3001", token: "abcdef1234", p: 1, pt: "aa11bb22cc" });

  // VM 1 resolves initial image -> stores nl-step-1 in flare.storage
  const img1 = normalizeWire(
    await mangaVm1.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: stdToken, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(img1.url, "https://hath1.hath.network:44321/h/a.jpg");
  assert.equal(img1.customHeaders, undefined);

  // VM 2 (completely separate JS VM!) gets imageLoadFailed -> reads nl-step-1 from flare.storage!
  const img2 = normalizeWire(
    await mangaVm2.mangaService.pageImage(
      {
        key: { id: "3001/abcdef1234", host: "exhentai.org" },
        chapterId: "3001/abcdef1234",
        pageId: "1",
        pageToken: stdToken,
        attempt: 1,
        reason: "imageLoadFailed",
        failedUrl: img1.url,
      },
      ctx,
    ),
  );
  assert.equal(pageReqUrls[1], "https://exhentai.org/s/aa11bb22cc/3001-1?nl=nl-step-1");
  assert.equal(img2.url, "https://hath2.hath.network:44321/h/b.jpg");

  // Subsequent initial call clears stale nl
  await mangaVm1.mangaService.pageImage(
    { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: stdToken, attempt: 0, reason: "initial" },
    ctx,
  );
  assert.equal(pageReqUrls[2], "https://exhentai.org/s/aa11bb22cc/3001-1");

  // Original image resolution via manual 302 Location header + fallback when fullimg fails
  await shared.open("options").write({ set: { loadOriginal: true } });
  const origImg = normalizeWire(
    await mangaVm1.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: stdToken, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(origImg.url, "https://orig.hath.network:55555/h/orig/001.png");

  fullImgFail = true;
  const fallbackImg = normalizeWire(
    await mangaVm1.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: stdToken, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(fallbackImg.url, "https://hath1.hath.network:44321/h/a.jpg");

  // MPV imagedispatch with retry nl
  await shared.open("options").write({ set: { loadOriginal: false } });
  const mpvToken = JSON.stringify({ m: "mpv", gid: "3001", token: "abcdef1234", p: 2, k: "k2", mk: "mk99" });
  const mpv1 = normalizeWire(
    await mangaVm1.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "2", pageToken: mpvToken, attempt: 0, reason: "initial" },
      ctx,
    ),
  );
  assert.equal(mpv1.url, "https://node1.hath.network:1234/img1.jpg");

  const mpv2 = normalizeWire(
    await mangaVm2.mangaService.pageImage(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "2", pageToken: mpvToken, attempt: 1, reason: "imageLoadFailed", failedUrl: mpv1.url },
      ctx,
    ),
  );
  assert.equal(mpv2.url, "https://node2.hath.network:1234/img2.jpg");

  // 509 throws RateLimited
  force509 = true;
  await assert.rejects(
    () =>
      mangaVm1.mangaService.pageImage(
        { key: { id: "3001/abcdef1234", host: "exhentai.org" }, chapterId: "3001/abcdef1234", pageId: "1", pageToken: stdToken, attempt: 0, reason: "initial" },
        ctx,
      ),
    (err) => err.isFlareError && err.code === "RateLimited",
  );
});

test("post.mutate writes favorites, returns updatedPost (never invalidate), and primes 10s detail cache; manga.comments fetches ?hc=1 when needed", async () => {
  let favorited = false;
  let detailGets = 0;
  let hcGets = 0;
  const host = createMockHost({
    initialStorage: { options: { defaultFavSlot: 3 } },
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" },
    httpHandler(req) {
      if (req.url.includes("/gallerypopups.php") && req.method === "POST") {
        favorited = req.body.values.favcat !== "favdel";
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: "<html><body>OK</body></html>" };
      }
      if (req.url.includes("hc=1")) {
        hcGets += 1;
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: makeGalleryPageHtml("3001", "abcdef1234", 20, 0, 20, { favorited, withComments: true, hasMoreComments: false }),
        };
      }
      if (req.url.includes("/g/3001/abcdef1234/")) {
        detailGets += 1;
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"] },
          body: makeGalleryPageHtml("3001", "abcdef1234", 20, 0, 20, { favorited, withComments: true, hasMoreComments: true }),
        };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const mangaMod = await loadTsModule("src/services/manga.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "account" });

  // Bookmark -> writes favcat=3, refreshes detail, returns updatedPost
  const mutRes = normalizeWire(
    await mangaMod.postService.mutate(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, action: "Bookmark", parameters: {} },
      ctx,
    ),
  );
  assert.equal(mutRes.type, "updatedPost");
  assert.equal(mutRes.post.actions[0].action, "Unbookmark");
  assert.equal(mutRes.post.actions[0].active, true);
  assert.equal(host.httpLog[0].body.values.favcat, "3");
  assert.equal(detailGets, 1);

  // Immediate follow-up manga.detail hits 10s fresh cache -> 0 extra GETs!
  const detail = normalizeWire(
    await mangaMod.mangaService.detail({ key: { id: "3001/abcdef1234", host: "exhentai.org" } }, ctx),
  );
  assert.equal(detailGets, 1);
  assert.equal(detail.actions[0].active, true);

  // Unbookmark sends favcat=favdel
  const unRes = normalizeWire(
    await mangaMod.postService.mutate(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, action: "Unbookmark", parameters: {} },
      ctx,
    ),
  );
  assert.equal(unRes.type, "updatedPost");
  assert.equal(unRes.post.actions[0].action, "Bookmark");
  assert.equal(unRes.post.actions[0].active, false);

  // Comments fetches ?hc=1 because hasMoreComments was true
  const comments = normalizeWire(
    await mangaMod.mangaService.comments(
      { key: { id: "3001/abcdef1234", host: "exhentai.org" }, page: { direction: "refresh", limit: 50, parameters: {} } },
      ctx,
    ),
  );
  assert.equal(hcGets, 1);
  assert.equal(comments.items.length, 1);
  assert.equal(comments.endReached, true);
});
