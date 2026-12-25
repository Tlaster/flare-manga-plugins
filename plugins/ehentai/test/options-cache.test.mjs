import assert from "node:assert/strict";
import test from "node:test";
import { createMockHost, createSharedStorage, loadTsModule, normalizeWire } from "./harness.mjs";

test("normalizeOptions applies defaults and clamps invalid values", async () => {
  const host = createMockHost();
  const mod = await loadTsModule("src/options.ts", host);

  assert.deepEqual(normalizeWire(mod.normalizeOptions(undefined)), {
    excludedCats: 0,
    defaultFavSlot: 0,
    preferJapaneseTitle: true,
    bypassContentWarning: true,
    defaultToplistPeriod: "15",
    readingDirection: "rtl",
    loadOriginal: false,
    useMpv: false,
  });

  assert.deepEqual(
    normalizeWire(
      mod.normalizeOptions({
        excludedCats: 99999,
        defaultFavSlot: -3,
        preferJapaneseTitle: false,
        bypassContentWarning: false,
        defaultToplistPeriod: "99",
        readingDirection: "diagonal",
        loadOriginal: true,
        useMpv: true,
      }),
    ),
    {
      excludedCats: 1023,
      defaultFavSlot: 0,
      preferJapaneseTitle: false,
      bypassContentWarning: false,
      defaultToplistPeriod: "15",
      readingDirection: "rtl",
      loadOriginal: true,
      useMpv: true,
    },
  );
});

test("readOptions reads persisted options and favnames cache stores 10 slot names", async () => {
  const host = createMockHost({
    initialStorage: {
      options: { excludedCats: 128, defaultFavSlot: 4, readingDirection: "webtoon", loadOriginal: true },
    },
  });
  const mod = await loadTsModule("src/options.ts", host);

  const opts = normalizeWire(await mod.readOptions());
  assert.equal(opts.excludedCats, 128);
  assert.equal(opts.defaultFavSlot, 4);
  assert.equal(opts.readingDirection, "webtoon");
  assert.equal(opts.loadOriginal, true);

  assert.equal(await mod.readCachedFavNames("exhentai.org:123456"), null);
  const names = Array.from({ length: 10 }, (_, i) => `Slot ${i}`);
  await mod.writeCachedFavNames("exhentai.org:123456", names);
  assert.deepEqual(normalizeWire(await mod.readCachedFavNames("exhentai.org:123456")), names);
});

test("cache_gallery enforces 40-entry LRU cap and supports clearing freshDetail", async () => {
  const host = createMockHost();
  const cache = await loadTsModule("src/cache.ts", host);

  for (let i = 0; i < 45; i += 1) {
    const key = cache.galleryCacheKey("https://e-hentai.org", String(1000 + i), "abcdef1234");
    await cache.upsertGalleryCache(key, () => ({
      totalCount: 20,
      pageSize: 20,
      thumbsByPage: {},
      freshDetailAt: 1000 + i,
      updatedAt: 1000 + i,
    }));
  }

  const snap = await host.storage.open("cache_gallery").read();
  assert.equal(Object.keys(snap.values).length, 40);
  // Oldest 5 entries (1000..1004) evicted, newest (1044) kept
  assert.equal(
    await cache.readGalleryCache(cache.galleryCacheKey("https://e-hentai.org", "1000", "abcdef1234")),
    null,
  );
  const newestKey = cache.galleryCacheKey("https://e-hentai.org", "1044", "abcdef1234");
  const newest = await cache.readGalleryCache(newestKey);
  assert.equal(newest.totalCount, 20);
  assert.equal(newest.freshDetailAt, 1044);

  await cache.clearGalleryFreshDetail(newestKey);
  const cleared = await cache.readGalleryCache(newestKey);
  assert.equal(cleared.freshDetailAt, undefined);
  assert.equal(cleared.freshDetail, undefined);
});

test("Review Focus #3: cache_nl survives CAS conflicts across isolated VMs, enforces 120-key LRU, and deletes on null", async () => {
  const shared = createSharedStorage();
  const vm1Host = createMockHost({ storage: shared });
  const vm2Host = createMockHost({ storage: shared });
  const cacheVm1 = await loadTsModule("src/cache.ts", vm1Host);
  const cacheVm2 = await loadTsModule("src/cache.ts", vm2Host);

  // Inject 2 consecutive CAS conflicts: 3rd attempt must succeed
  shared.injectConflictOnce("cache_nl", 2);
  await cacheVm1.writeNlToken("3001", 1, "nl-111");
  assert.equal(await cacheVm2.readNlToken("3001", 1), "nl-111");

  // Inject 5 conflicts (> 3 retries): must degrade gracefully without throwing
  shared.injectConflictOnce("cache_nl", 5);
  await assert.doesNotReject(() => cacheVm2.writeNlToken("3001", 2, "nl-222"));

  // Fill > 120 entries and verify LRU cap <= 120
  for (let p = 1; p <= 130; p += 1) {
    await cacheVm1.writeNlToken("9000", p, `nl-${p}`);
  }
  const snap = await shared.open("cache_nl").read();
  assert.ok(Object.keys(snap.values).length <= 120, `Expected <= 120 keys, got ${Object.keys(snap.values).length}`);
  assert.equal(await cacheVm2.readNlToken("9000", 130), "nl-130");

  // Delete entry with null
  await cacheVm2.writeNlToken("9000", 130, null);
  assert.equal(await cacheVm1.readNlToken("9000", 130), null);
});
