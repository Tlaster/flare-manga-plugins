import assert from "node:assert/strict";
import test from "node:test";
import { createMockHost, loadTsModule, makeContext, normalizeWire } from "./harness.mjs";

const THUMBNAIL_HTML = `<!doctype html><html><body>
  <div id="nb"><a href="/">Front Page</a></div>
  <div class="searchnav">
    <div><a id="unext" href="https://exhentai.org/favorites.php?next=3001234-1700000000">Next &gt;</a></div>
  </div>
  <div class="itg gld">
    <div class="gl1t">
      <div class="gl4t glname"><a href="https://exhentai.org/g/3001234/abcdef1234/">Sample Thumb [Chinese]</a></div>
      <div class="gl3t">
        <a href="https://exhentai.org/g/3001234/abcdef1234/">
          <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://s.exhentai.org/t/30/01/thumb1.jpg" title="Sample Thumb [Chinese]" />
        </a>
      </div>
      <div class="gl5t">
        <div>
          <div class="cs ct2">Doujinshi</div>
          <div id="posted_3001234" style="border-color:#f00;background-color:rgba(255,0,0,0.1)">2025-11-01 12:30</div>
        </div>
        <div>
          <div class="ir" style="background-position:-16px -21px;opacity:1"></div>
          <div>42 pages</div>
        </div>
      </div>
      <div class="gl6t"><div class="gt" title="language:chinese">chinese</div></div>
    </div>
  </div>
</body></html>`;

const EXTENDED_HTML = `<!doctype html><html><body>
  <div id="nb"><a href="/">Front Page</a></div>
  <table class="itg glte"><tbody>
    <tr>
      <td class="gl1e"><div style="width:250px"><a href="https://e-hentai.org/g/4001/1122334455/"><img src="https://ehgt.org/t/40/01/ext.jpg" title="Extended Gallery Title" /></a></div></td>
      <td class="gl2e">
        <div>
          <div class="gl3e">
            <div class="cn ct3">Manga</div>
            <div id="posted_4001" style="border-color:#080">2025-10-15 08:05</div>
            <div class="ir" style="background-position:-0px -1px"></div>
            <div><a href="https://e-hentai.org/uploader/Bob">Bob</a></div>
            <div>120 pages</div>
          </div>
          <a href="https://e-hentai.org/g/4001/1122334455/">
            <div class="gl4e glname">
              <div class="glink">Extended Gallery Title</div>
              <div><table><tr><td class="tc">language:</td><td><div class="gtl">japanese</div></td></tr></table></div>
            </div>
          </a>
        </div>
      </td>
    </tr>
  </tbody></table>
</body></html>`;

const COMPACT_HTML = `<!doctype html><html><body>
  <div id="nb"><a href="/">Front Page</a></div>
  <table class="itg gltc"><tbody>
    <tr><th>Category</th><th>Published</th><th>Name</th><th>Uploader</th></tr>
    <tr>
      <td class="gl1c glcat"><div class="cn ct4">Artist CG</div></td>
      <td class="gl2c">
        <div class="glthumb"><div><img src="https://ehgt.org/t/50/01/cmp.jpg" title="Compact Gallery" /></div></div>
        <div>
          <div id="posted_5001">2025-09-20 19:45</div>
          <div class="ir" style="background-position:-32px -1px"></div>
        </div>
      </td>
      <td class="gl3c glname">
        <a href="https://e-hentai.org/g/5001/aabbccddee/">
          <div class="glink">Compact Gallery</div>
          <div><div class="gt" title="language:english">english</div><div class="gt" title="artist:carol">carol</div></div>
        </a>
      </td>
      <td class="gl4c glhide">
        <div><a href="https://e-hentai.org/uploader/Carol">Carol</a></div>
        <div>18 pages</div>
      </td>
    </tr>
  </tbody></table>
</body></html>`;

const MINIMAL_HTML = `<!doctype html><html><body>
  <div id="nb"><a href="/">Front Page</a></div>
  <table class="itg gltm"><tbody>
    <tr><th>Cat</th><th>Pub</th><th>Name</th><th>Uploader</th><th>Pages</th></tr>
    <tr>
      <td class="gl1m glcat"><div class="cn ct5">Game CG</div></td>
      <td class="gl2m">
        <div class="glthumb"><div><img data-src="//ehgt.org/t/60/01/min.jpg" src="data:image/gif;base64,R0l=" title="Minimal Gallery" /></div></div>
        <div id="posted_6001">2025-08-01 00:00</div>
        <div class="ir" style="background-position:-16px -1px"></div>
      </td>
      <td class="gl3m glname"><a href="/g/6001/ffeeddccbb/"><div class="glink">Minimal Gallery</div></a></td>
      <td class="gl4m glhide"><a href="/uploader/Dave">Dave</a></td>
      <td class="gl5m">64 pages</td>
    </tr>
  </tbody></table>
</body></html>`;

const FAVORITES_HTML = `<!doctype html><html><body>
  <div id="nb"></div>
  <div class="nosel">
    <div class="fp"><div style="float:right">12</div><div class="i"></div><div>Doujin Best</div></div>
    <div class="fp"><div style="float:right">5</div><div class="i"></div><div>Translated</div></div>
    <div class="fp"><div style="float:right">0</div><div class="i"></div><div>Artist CG</div></div>
    <div class="fp"><div style="float:right">3</div><div class="i"></div><div>Slot 3</div></div>
    <div class="fp"><div style="float:right">1</div><div class="i"></div><div>Slot 4</div></div>
    <div class="fp"><div style="float:right">2</div><div class="i"></div><div>Slot 5</div></div>
    <div class="fp"><div style="float:right">8</div><div class="i"></div><div>Slot 6</div></div>
    <div class="fp"><div style="float:right">4</div><div class="i"></div><div>Slot 7</div></div>
    <div class="fp"><div style="float:right">9</div><div class="i"></div><div>Slot 8</div></div>
    <div class="fp"><div style="float:right">7</div><div class="i"></div><div>Read Later</div></div>
    <div class="fp fps">Show All Favorites</div>
  </div>
</body></html>`;

const TOPLIST_HTML = `<!doctype html><html><body>
  <div id="nb"></div>
  <table class="ptt"><tbody><tr><td class="ptds"><a href="?tl=15&amp;p=0">1</a></td><td><a href="?tl=15&amp;p=1">2</a></td><td><a href="?tl=15&amp;p=1">&gt;</a></td></tr></tbody></table>
  <table class="itg gltc"><tbody>
    <tr>
      <td class="gl1c glcat"><div class="cn ct2">Doujinshi</div></td>
      <td class="gl2c"><div class="glthumb"><div><img src="https://ehgt.org/t/70/01/top.jpg" /></div></div><div><div>2025-12-01 10:00</div><div class="ir" style="background-position:0px -1px"></div></div></td>
      <td class="gl3c glname"><a href="https://e-hentai.org/g/7001/12345abcde/"><div class="glink">Top Ranked</div></a></td>
      <td class="gl4c"><div><a href="/uploader/TopUp">TopUp</a></div><div>30 pages</div></td>
    </tr>
  </tbody></table>
</body></html>`;

test("parses all 4 E-Hentai list layouts without preference pollution", async () => {
  const host = createMockHost();
  const list = await loadTsModule("src/parsers/list.ts", host);

  // 1. Thumbnail + Review Focus #2 compound next cursor
  const thumb = normalizeWire(await list.parseGalleryListHtml(THUMBNAIL_HTML, "https://exhentai.org/favorites.php"));
  assert.equal(thumb.items.length, 1);
  assert.equal(thumb.items[0].gid, "3001234");
  assert.equal(thumb.items[0].token, "abcdef1234");
  assert.equal(thumb.items[0].title, "Sample Thumb [Chinese]");
  assert.equal(thumb.items[0].coverUrl, "https://s.exhentai.org/t/30/01/thumb1.jpg");
  assert.equal(thumb.items[0].category, "Doujinshi");
  assert.equal(thumb.items[0].rating, 3.5);
  assert.equal(thumb.items[0].pages, 42);
  assert.equal(thumb.items[0].favoriteSlot, 1);
  assert.equal(thumb.items[0].language, "chinese");
  assert.equal(thumb.items[0].postedAt, "2025-11-01T12:30:00Z");
  assert.equal(thumb.nextCursor, "3001234-1700000000");
  assert.equal(thumb.endReached, false);

  // 2. Extended
  const ext = normalizeWire(await list.parseGalleryListHtml(EXTENDED_HTML, "https://e-hentai.org/"));
  assert.equal(ext.items.length, 1);
  assert.equal(ext.items[0].gid, "4001");
  assert.equal(ext.items[0].title, "Extended Gallery Title");
  assert.equal(ext.items[0].category, "Manga");
  assert.equal(ext.items[0].uploader, "Bob");
  assert.equal(ext.items[0].rating, 5);
  assert.equal(ext.items[0].pages, 120);
  assert.equal(ext.items[0].favoriteSlot, 4);
  assert.equal(ext.endReached, true);

  // 3. Compact
  const cmp = normalizeWire(await list.parseGalleryListHtml(COMPACT_HTML, "https://e-hentai.org/"));
  assert.equal(cmp.items.length, 1);
  assert.equal(cmp.items[0].gid, "5001");
  assert.equal(cmp.items[0].title, "Compact Gallery");
  assert.equal(cmp.items[0].category, "Artist CG");
  assert.equal(cmp.items[0].uploader, "Carol");
  assert.equal(cmp.items[0].rating, 3);
  assert.equal(cmp.items[0].pages, 18);
  assert.equal(cmp.items[0].language, "english");

  // 4. Minimal
  const min = normalizeWire(await list.parseGalleryListHtml(MINIMAL_HTML, "https://e-hentai.org/"));
  assert.equal(min.items.length, 1);
  assert.equal(min.items[0].gid, "6001");
  assert.equal(min.items[0].title, "Minimal Gallery");
  assert.equal(min.items[0].coverUrl, "https://ehgt.org/t/60/01/min.jpg");
  assert.equal(min.items[0].uploader, "Dave");
  assert.equal(min.items[0].rating, 4);
  assert.equal(min.items[0].pages, 64);
});

test("parses toplist page-number pagination, favorites 10-slot names, and rejects broken pages", async () => {
  const host = createMockHost();
  const list = await loadTsModule("src/parsers/list.ts", host);

  const top = normalizeWire(
    await list.parseGalleryListHtml(TOPLIST_HTML, "https://e-hentai.org/toplist.php?tl=15&p=0", {
      isToplist: true,
      currentToplistPage: 0,
    }),
  );
  assert.equal(top.items.length, 1);
  assert.equal(top.nextCursor, "1");
  assert.equal(top.endReached, false);

  const favs = normalizeWire(await list.parseFavoriteCategoryNames(FAVORITES_HTML));
  assert.ok(favs);
  assert.equal(favs.names.length, 10);
  assert.equal(favs.names[0], "Doujin Best");
  assert.equal(favs.names[9], "Read Later");
  assert.equal(favs.counts[0], 12);

  assert.equal(await list.parseFavoriteCategoryNames("<html><body><div id='nb'></div></body></html>"), null);

  await assert.rejects(
    () => list.parseGalleryListHtml("<html><body>Nothing here</body></html>", "https://e-hentai.org/"),
    (err) => err.isFlareError && err.code === "InvalidResponse",
  );
});

test("mapGalleryCardToPost rewrites host, isolates ExHentai cookies, and attaches Bookmark actions for accounts", async () => {
  const host = createMockHost();
  const list = await loadTsModule("src/parsers/list.ts", host);
  const parsed = await list.parseGalleryListHtml(THUMBNAIL_HTML, "https://exhentai.org/favorites.php");
  const cred = { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" };
  const opts = {
    excludedCats: 0,
    defaultFavSlot: 0,
    preferJapaneseTitle: true,
    bypassContentWarning: true,
    defaultToplistPeriod: "15",
    readingDirection: "rtl",
    loadOriginal: false,
    useMpv: false,
  };

  const accPost = normalizeWire(
    list.mapGalleryCardToPost(parsed.items[0], makeContext({ origin: "https://exhentai.org", scope: "account" }), cred, opts),
  );
  assert.deepEqual(accPost.key, { id: "3001234/abcdef1234", host: "exhentai.org" });
  assert.equal(accPost.detailType, "manga");
  assert.equal(accPost.showGalleryContent, true);
  assert.match(accPost.media[0].customHeaders.Cookie, /igneous=ig1/);
  // favoriteSlot === 1 -> Unbookmark active
  assert.equal(accPost.actions[0].action, "Unbookmark");
  assert.equal(accPost.actions[0].active, true);
  assert.equal(accPost.actions[0].enabled, true);

  const guestPost = normalizeWire(
    list.mapGalleryCardToPost(
      parsed.items[0],
      makeContext({ origin: "https://e-hentai.org", scope: "guest", credentialAvailable: false }),
      null,
      opts,
    ),
  );
  assert.equal(guestPost.key.host, "e-hentai.org");
  assert.equal(guestPost.actions, undefined);
});

const GALLERY_DETAIL_HTML = `<!doctype html><html><body>
  <div id="nb"><a href="/">Front Page</a></div>
  <div class="gm">
    <div id="gd1"><div style="width:250px;height:350px;background:transparent url(https://s.exhentai.org/t/30/01/cover_main.jpg) 0 0 no-repeat"></div></div>
    <div id="gd2">
      <h1 id="gn">[Circle] English Gallery Title</h1>
      <h1 id="gj">[サークル] 日本語タイトル</h1>
    </div>
    <div id="gmid">
      <div id="gd3">
        <div id="gdc"><div class="cs ct2">Doujinshi</div></div>
        <div id="gdn"><a href="https://exhentai.org/uploader/Alice">Alice</a></div>
        <div id="gdd"><table>
          <tr><td class="gdt1">Posted:</td><td class="gdt2">2025-11-10 09:15</td></tr>
          <tr><td class="gdt1">Parent:</td><td class="gdt2"><a href="https://exhentai.org/g/2999/1111111111/">2999</a></td></tr>
          <tr><td class="gdt1">Visible:</td><td class="gdt2">Yes</td></tr>
          <tr><td class="gdt1">Language:</td><td class="gdt2">Chinese &nbsp;<span class="halp">TR</span></td></tr>
          <tr><td class="gdt1">File Size:</td><td class="gdt2">85.4 MiB</td></tr>
          <tr><td class="gdt1">Length:</td><td class="gdt2">42 pages</td></tr>
          <tr><td class="gdt1">Favorited:</td><td class="gdt2">321 times</td></tr>
        </table></div>
        <div id="gdr">
          <div id="rating_label">Average: 4.82</div>
          <span id="rating_count">88</span>
        </div>
      </div>
      <div id="gd4">
        <div id="taglist"><table>
          <tr><td class="tc">language:</td><td><div class="gt"><a href="/tag/language:chinese">chinese</a></div><div class="gt"><a href="/tag/language:translated">translated</a></div></td></tr>
          <tr><td class="tc">artist:</td><td><div class="gt"><a href="/tag/artist:bob+smith">bob smith</a></div></td></tr>
          <tr><td class="tc">female:</td><td><div class="gtl"><a href="/tag/female:sole+female">sole female</a></div></td></tr>
        </table></div>
      </div>
      <div id="gd5">
        <div id="fav"><div class="i" style="background-position:0px -21px"></div><a id="favoritelink" href="#">Doujin Best</a></div>
      </div>
    </div>
  </div>
  <div id="gnd">
    <a href="https://exhentai.org/g/3009999/9999999999/">[Circle] Updated v2</a>, added 2025-12-01 10:00<br />
  </div>
  <div id="gdt">
    <a href="https://exhentai.org/s/aa11bb22cc/3001234-1"><div title="Page 1: 001.jpg" style="width:200px;height:280px;background:transparent url(https://s.exhentai.org/m/3001/sprite0.jpg) -200px 0 no-repeat"></div></a>
    <a href="https://exhentai.org/s/dd33ee44ff/3001234-2"><img alt="2" title="Page 2: 002.jpg" src="https://s.exhentai.org/t/30/01/large_p2.jpg" /></a>
  </div>
  <div id="cdiv">
    <div class="c1">
      <a name="c9001"></a>
      <div class="c2">
        <div class="c3">Posted on 12 December 2025, 14:30 by: <a href="/uploader/Alice">Alice</a></div>
        <div class="c4 nosel">Uploader Comment</div>
        <div class="c5 nosel">Score <span id="comment_score_9001">+15</span></div>
      </div>
      <div class="c6" id="comment_9001">Thanks for reading! <a href="https://exhentai.org/g/2999/1111111111/">Previous</a></div>
    </div>
    <div id="chd"><p><a href="https://exhentai.org/g/3001234/abcdef1234/?hc=1#comments">Show all comments</a></p></div>
  </div>
</body></html>`;

const LEGACY_SPRITE_HTML = `<!doctype html><html><body>
  <div id="gdt">
    <div class="gdtm" style="height:170px"><div style="width:100px;height:140px;background:transparent url(https://ehgt.org/m/10/sheet.jpg) -100px 0 no-repeat"><a href="https://e-hentai.org/s/1122334455/777-3"><img alt="03" src="https://ehgt.org/g/blank.gif" /></a></div></div>
  </div>
</body></html>`;

const IMAGE_PAGE_HTML = `<!doctype html><html><body>
  <div id="i3"><a onclick="return load_image(2, 'next')"><img id="img" src="https://ab12.hath.network:44321/h/abc/keystamp=1/001.jpg" style="height:1280px;width:900px" /></a></div>
  <div id="i6"><a id="loadfail" href="#" onclick="return nl('12345-67890')">Click here if the image fails loading</a></div>
  <div id="i7"><a href="https://exhentai.org/fullimg/3001234/1/deadbeef/001.png">Download original 2400 x 3400 4.2 MiB</a></div>
</body></html>`;

const IMAGE_509_HTML = `<!doctype html><html><body>
  <div id="i3"><img id="img" src="https://ehgt.org/g/509.gif" /></div>
</body></html>`;

const MPV_PAGE_HTML = `<!doctype html><html><body><script>
  var gid = 3001234;
  var mpvkey = "mpv_secret_key_99";
  var imagelist = [{"n":"001.jpg","k":"key001","t":"https://ehgt.org/t/01.jpg"},{"n":"002.jpg","k":"key002","t":"https://ehgt.org/m/sprite.jpg"}];
</script></body></html>`;

test("parses gallery detail, title preference, tagGroups, ascending versions with subtitle, comments, and Review Focus #5 sprite vs standalone thumbs", async () => {
  const host = createMockHost();
  const detailMod = await loadTsModule("src/parsers/detail.ts", host);

  const parsed = normalizeWire(
    await detailMod.parseGalleryDetailHtml(GALLERY_DETAIL_HTML, "3001234", "abcdef1234", "https://exhentai.org/g/3001234/abcdef1234/"),
  );
  assert.equal(parsed.titleEn, "[Circle] English Gallery Title");
  assert.equal(parsed.titleJp, "[サークル] 日本語タイトル");
  assert.equal(parsed.coverUrl, "https://s.exhentai.org/t/30/01/cover_main.jpg");
  assert.equal(parsed.totalCount, 42);
  assert.equal(parsed.favoritesCount, 321);
  assert.equal(parsed.rating, 4.82);
  assert.equal(parsed.ratingCount, 88);
  assert.equal(parsed.isFavorited, true);
  assert.equal(parsed.favoriteSlotName, "Doujin Best");
  assert.equal(parsed.tagGroups.length, 3);
  assert.equal(parsed.newerVersions.length, 1);
  assert.equal(parsed.newerVersions[0].gid, "3009999");

  // Review Focus #5: page 1 sprite sheet -> previewUrl null; page 2 standalone <img> -> previewUrl populated
  assert.equal(parsed.page0Thumbs.length, 2);
  assert.equal(parsed.page0Thumbs[0].pageNum, 1);
  assert.equal(parsed.page0Thumbs[0].ptoken, "aa11bb22cc");
  assert.equal(parsed.page0Thumbs[0].previewUrl, null);
  assert.equal(parsed.page0Thumbs[1].pageNum, 2);
  assert.equal(parsed.page0Thumbs[1].ptoken, "dd33ee44ff");
  assert.equal(parsed.page0Thumbs[1].previewUrl, "https://s.exhentai.org/t/30/01/large_p2.jpg");

  // Legacy .gdtm blank.gif sprite sheet also omits previewUrl
  const legacyThumbs = normalizeWire(
    await detailMod.parseGalleryThumbnailsHtml(LEGACY_SPRITE_HTML, "https://e-hentai.org/g/777/aaa/"),
  );
  assert.equal(legacyThumbs.length, 1);
  assert.equal(legacyThumbs[0].pageNum, 3);
  assert.equal(legacyThumbs[0].ptoken, "1122334455");
  assert.equal(legacyThumbs[0].previewUrl, null);

  // Comments
  assert.equal(parsed.comments.length, 1);
  assert.equal(parsed.comments[0].id, "c9001");
  assert.equal(parsed.comments[0].author, "Alice");
  assert.equal(parsed.comments[0].postedAt, "2025-12-12T14:30:00Z");
  assert.equal(parsed.comments[0].isUploader, true);
  assert.equal(parsed.hasMoreComments, true);

  // MangaV1 mapping: preferJapaneseTitle + ascending chapters with subtitle (NO pageCount!)
  const cred = { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789", igneous: "ig1" };
  const opts = {
    excludedCats: 0,
    defaultFavSlot: 0,
    preferJapaneseTitle: true,
    bypassContentWarning: true,
    defaultToplistPeriod: "15",
    readingDirection: "rtl",
    loadOriginal: false,
    useMpv: false,
  };
  const manga = normalizeWire(
    detailMod.mapGalleryDetailToManga(parsed, makeContext({ origin: "https://exhentai.org" }), cred, opts),
  );
  assert.equal(manga.title, "[サークル] 日本語タイトル");
  assert.deepEqual(manga.altTitles, ["[Circle] English Gallery Title"]);
  assert.equal(manga.chapters.length, 2);
  assert.equal(manga.chapters[0].id, "3001234/abcdef1234");
  assert.equal(manga.chapters[0].subtitle, "42 pages");
  assert.equal("pageCount" in manga.chapters[0], false);
  assert.equal(manga.chapters[1].id, "3009999/9999999999");
  assert.equal(manga.tagGroups[1].tags[0].target.type, "timelinePage");
  assert.equal(manga.tagGroups[1].tags[0].target.display, "Grid");
  assert.deepEqual(manga.tagGroups[1].tags[0].target.parameters, { namespace: "artist", tag: "bob smith" });
  assert.equal(manga.actions[0].action, "Unbookmark");
  assert.equal(manga.actions[0].active, true);
});

test("parses /s/ image page, nl token, fullimg, 509, and MPV page/dispatch JSON", async () => {
  const host = createMockHost();
  const pageMod = await loadTsModule("src/parsers/page.ts", host);

  const img = normalizeWire(await pageMod.parseImagePageHtml(IMAGE_PAGE_HTML, "https://exhentai.org/s/aa11bb22cc/3001234-1"));
  assert.equal(img.imageUrl, "https://ab12.hath.network:44321/h/abc/keystamp=1/001.jpg");
  assert.equal(img.nlToken, "12345-67890");
  assert.equal(img.fullImgUrl, "https://exhentai.org/fullimg/3001234/1/deadbeef/001.png");
  assert.equal(img.is509, false);

  const limit = normalizeWire(await pageMod.parseImagePageHtml(IMAGE_509_HTML, "https://e-hentai.org/s/aa/1-1"));
  assert.equal(limit.is509, true);

  const mpv = normalizeWire(pageMod.parseMpvPageHtml(MPV_PAGE_HTML));
  assert.ok(mpv);
  assert.equal(mpv.mpvkey, "mpv_secret_key_99");
  assert.equal(mpv.imagelist.length, 2);
  assert.equal(mpv.imagelist[0].k, "key001");
  assert.equal(pageMod.parseMpvPageHtml("<html><body>MPV not available</body></html>"), null);

  const dispatch = normalizeWire(
    pageMod.parseMpvDispatchJson(JSON.stringify({ i: "https://hath.network:1234/img.jpg", lf: "fullimg/3001234/1/x", s: "nl-mpv-1" })),
  );
  assert.equal(dispatch.imageUrl, "https://hath.network:1234/img.jpg");
  assert.equal(dispatch.fullImgPath, "fullimg/3001234/1/x");
  assert.equal(dispatch.nlToken, "nl-mpv-1");
  assert.equal(dispatch.is509, false);

  const dispatch509 = normalizeWire(
    pageMod.parseMpvDispatchJson(JSON.stringify({ i: "https://ehgt.org/g/509.gif", s: "" })),
  );
  assert.equal(dispatch509.is509, true);
});

test("extracts exact cover width/height from all 4 list layouts, detail #gd1, /s/ #img, and MPV xres/yres with 250x354 fallback", async () => {
  const host = createMockHost();
  const listMod = await loadTsModule("src/parsers/list.ts", host);
  const detailMod = await loadTsModule("src/parsers/detail.ts", host);
  const pageMod = await loadTsModule("src/parsers/page.ts", host);
  const opts = {
    excludedCats: 0,
    defaultFavSlot: 0,
    preferJapaneseTitle: true,
    bypassContentWarning: true,
    defaultToplistPeriod: "15",
    readingDirection: "rtl",
    loadOriginal: false,
    useMpv: false,
  };
  const ctx = makeContext({ origin: "https://e-hentai.org", scope: "guest", credentialAvailable: false });

  // Landscape cover in Thumbnail layout (exact inline style on img)
  const landscapeHtml = `<!doctype html><html><body><div id="nb"></div><div class="itg gld">
    <div class="gl1t">
      <div class="gl4t"><a href="https://e-hentai.org/g/8801/abcdef1234/">Landscape CG Set</a></div>
      <div class="gl3t" style="height:200px"><a href="https://e-hentai.org/g/8801/abcdef1234/"><img src="https://ehgt.org/t/88/land.jpg" style="height:180px;width:250px" /></a></div>
      <div class="gl5t"><div class="cs">Artist CG</div><div>2025-12-01 10:00</div></div>
    </div>
    <div class="gl1t">
      <div class="gl4t"><a href="https://e-hentai.org/g/8802/abcdef1234/">No Size Fallback</a></div>
      <div class="gl3t"><a href="https://e-hentai.org/g/8802/abcdef1234/"><img src="https://ehgt.org/t/88/nosize.jpg" /></a></div>
      <div class="gl5t"><div class="cs">Doujinshi</div><div>2025-12-01 10:00</div></div>
    </div>
  </div></body></html>`;
  const listParsed = normalizeWire(await listMod.parseGalleryListHtml(landscapeHtml, "https://e-hentai.org/"));
  const postLandscape = normalizeWire(listMod.mapGalleryCardToPost(listParsed.items[0], ctx, null, opts));
  const postFallback = normalizeWire(listMod.mapGalleryCardToPost(listParsed.items[1], ctx, null, opts));
  assert.equal(postLandscape.media[0].width, 250);
  assert.equal(postLandscape.media[0].height, 180);
  assert.equal(postFallback.media[0].width, 250);
  assert.equal(postFallback.media[0].height, 354);

  // Compact layout .glthumb img inline style
  const compactSizeHtml = `<!doctype html><html><body><div id="nb"></div><table class="itg gltc"><tbody><tr>
    <td class="gl1c"><div class="cn">Manga</div></td>
    <td class="gl2c"><div class="glthumb" style="height:310px"><div><img src="https://ehgt.org/t/88/c.jpg" style="height:300px; width:212px" /></div></div><div>2025-12-01 10:00</div></td>
    <td class="gl3c"><a href="https://e-hentai.org/g/8803/abcdef1234/"><div class="glink">Compact Sized</div></a></td>
    <td class="gl4c"><div>20 pages</div></td>
  </tr></tbody></table></body></html>`;
  const cmpParsed = normalizeWire(await listMod.parseGalleryListHtml(compactSizeHtml, "https://e-hentai.org/"));
  const postCmp = normalizeWire(listMod.mapGalleryCardToPost(cmpParsed.items[0], ctx, null, opts));
  assert.equal(postCmp.media[0].width, 212);
  assert.equal(postCmp.media[0].height, 300);

  // Detail #gd1 div inline style -> MangaV1.cover & mapGalleryDetailToPost
  const detParsed = normalizeWire(
    await detailMod.parseGalleryDetailHtml(GALLERY_DETAIL_HTML, "3001234", "abcdef1234", "https://exhentai.org/g/3001234/abcdef1234/"),
  );
  const manga = normalizeWire(detailMod.mapGalleryDetailToManga(detParsed, ctx, null, opts));
  const detPost = normalizeWire(detailMod.mapGalleryDetailToPost(detParsed, ctx, null, opts));
  assert.equal(manga.cover.width, 250);
  assert.equal(manga.cover.height, 350);
  assert.equal(detPost.media[0].width, 250);
  assert.equal(detPost.media[0].height, 350);

  // /s/ page #img inline style -> width & height
  const imgParsed = normalizeWire(await pageMod.parseImagePageHtml(IMAGE_PAGE_HTML, "https://exhentai.org/s/aa11bb22cc/3001234-1"));
  assert.equal(imgParsed.width, 900);
  assert.equal(imgParsed.height, 1280);

  // MPV imagedispatch xres/yres -> width & height
  const mpvDisp = normalizeWire(
    pageMod.parseMpvDispatchJson(JSON.stringify({ i: "https://hath.network:1234/1.jpg", s: "nl1", xres: "1280", yres: "1810" })),
  );
  assert.equal(mpvDisp.width, 1280);
  assert.equal(mpvDisp.height, 1810);
});
