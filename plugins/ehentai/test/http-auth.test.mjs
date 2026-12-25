import assert from "node:assert/strict";
import test from "node:test";
import { createMockHost, loadTsModule, makeContext, normalizeWire } from "./harness.mjs";

const OK_HTML = `<!doctype html><html><body><div id="nb"><a href="/">Front Page</a></div><div class="itg gld"></div></body></html>`;
const UCONFIG_OK = `<!doctype html><html><body><div id="nb"></div><form id="uconfig">Settings</form></body></html>`;
const FORUM_PROFILE = `<!doctype html><html><body><div id="profilename">Alice</div><img class="avatar" src="https://forums.e-hentai.org/uploads/av-123456.jpg" /></body></html>`;

test("Review Focus #1: buildMediaCustomHeaders isolates ExHentai cookies strictly to exhentai.org hosts", async () => {
  const host = createMockHost();
  const http = await loadTsModule("src/http.ts", host);
  const cred = {
    memberId: "123456",
    passHash: "abcdef0123456789abcdef0123456789",
    igneous: "goodigneous",
    userAgent: "FlareTest/1.0",
  };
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

  const exThumb = normalizeWire(
    http.buildMediaCustomHeaders("https://s.exhentai.org/t/01/02/cover.jpg", "https://exhentai.org", cred, opts),
  );
  assert.ok(exThumb, "s.exhentai.org must receive customHeaders");
  assert.match(exThumb.Cookie, /ipb_member_id=123456/);
  assert.match(exThumb.Cookie, /igneous=goodigneous/);
  assert.equal(exThumb["User-Agent"], "FlareTest/1.0");
  assert.equal(exThumb.Referer, "https://exhentai.org/");

  const exDirect = normalizeWire(
    http.buildMediaCustomHeaders("https://exhentai.org/t/cover.jpg", "https://exhentai.org", cred, opts),
  );
  assert.ok(exDirect && /igneous=goodigneous/.test(exDirect.Cookie));

  // Public CDN & H@H nodes MUST NEVER receive ExHentai cookies!
  assert.equal(
    http.buildMediaCustomHeaders("https://ehgt.org/t/01/02/cover.jpg", "https://exhentai.org", cred, opts),
    undefined,
  );
  assert.equal(
    http.buildMediaCustomHeaders("https://ab12cd.hath.network:44321/h/xyz/keystamp=1", "https://exhentai.org", cred, opts),
    undefined,
  );
  assert.equal(
    http.buildMediaCustomHeaders("https://notexhentai.org/t/cover.jpg", "https://exhentai.org", cred, opts),
    undefined,
  );
});

test("Review Focus #4a: binary Sad Panda host.unavailable triggers HEAD probe, 1x silent igneous refresh, CAS save, and read retry", async () => {
  let getCalls = 0;
  let headCalls = 0;
  const host = createMockHost({
    initialCredential: {
      memberId: "123456",
      passHash: "abcdef0123456789abcdef0123456789",
      igneous: "stale_igneous",
    },
    httpHandler(req) {
      if (req.method === "GET" && req.url === "https://exhentai.org/") {
        getCalls += 1;
        if (getCalls === 1) {
          const err = new Error("Response body is not valid UTF-8");
          err.code = "host.unavailable";
          throw err;
        }
        const ig = (req.cookies || []).find((c) => c.name === "igneous")?.value;
        assert.equal(ig, "fresh_igneous_99");
        return { status: 200, url: req.url, headers: { "content-type": ["text/html; charset=UTF-8"] }, body: OK_HTML };
      }
      if (req.method === "HEAD" && req.url === "https://exhentai.org/") {
        headCalls += 1;
        const ig = (req.cookies || []).find((c) => c.name === "igneous")?.value;
        if (ig === "stale_igneous") {
          return { status: 200, url: req.url, headers: { "content-type": ["image/gif"] }, body: "" };
        }
        // Silent refresh without igneous returns fresh igneous!
        return {
          status: 200,
          url: req.url,
          headers: {
            "content-type": ["text/html; charset=UTF-8"],
            "set-cookie": ["igneous=fresh_igneous_99; path=/; domain=.exhentai.org"],
          },
          body: "",
        };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const http = await loadTsModule("src/http.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org" });
  const res = await http.ehRequest(ctx, { url: "https://exhentai.org/" });

  assert.equal(res.response.status, 200);
  assert.equal(getCalls, 2);
  assert.equal(headCalls, 2);
  assert.equal(host.credentialState.value.igneous, "fresh_igneous_99");
});

test("Review Focus #4b: persistent Sad Panda / mystery throws AuthenticationRequired (not ChallengeRequired) and never replays writes", async () => {
  let postCount = 0;
  const host = createMockHost({
    initialCredential: {
      memberId: "123456",
      passHash: "abcdef0123456789abcdef0123456789",
      igneous: "bad_ig",
    },
    httpHandler(req) {
      if (req.method === "HEAD") {
        return {
          status: 200,
          url: req.url,
          headers: {
            "content-type": ["image/gif"],
            "set-cookie": ["igneous=mystery; path=/"],
          },
          body: "",
        };
      }
      if (req.method === "POST") {
        postCount += 1;
        return { status: 200, url: req.url, headers: { "content-type": ["image/gif"] }, body: "" };
      }
      return { status: 200, url: req.url, headers: { "content-type": ["image/gif"] }, body: "" };
    },
  });

  const http = await loadTsModule("src/http.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org" });

  await assert.rejects(
    () => http.ehRequest(ctx, { url: "https://exhentai.org/" }),
    (err) => err.isFlareError && err.code === "AuthenticationRequired",
  );

  // Writes must NEVER be replayed
  await assert.rejects(
    () => http.ehRequest(ctx, { url: "https://exhentai.org/gallerypopups.php", method: "POST", isWrite: true }),
    (err) => err.isFlareError && err.code === "AuthenticationRequired",
  );
  assert.equal(postCount, 1);
});

test("Cloudflare challenge throws ChallengeRequired without seedCookies for accounts, RateLimited for guests", async () => {
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789" },
    httpHandler(req) {
      return {
        status: 403,
        url: req.url,
        headers: { "cf-mitigated": ["challenge"], "content-type": ["text/html"] },
        body: "<html><script src='/cdn-cgi/challenge-platform/h/b/orchestrate'></script></html>",
      };
    },
  });

  const http = await loadTsModule("src/http.ts", host);
  const accCtx = makeContext({ origin: "https://e-hentai.org", scope: "account" });
  await assert.rejects(
    () => http.ehRequest(accCtx, { url: "https://e-hentai.org/" }),
    (err) => {
      assert.equal(err.isFlareError, true);
      assert.equal(err.code, "ChallengeRequired");
      assert.equal(err.flareError.challenge.url, "https://e-hentai.org/");
      assert.equal("seedCookies" in err.flareError.challenge, false);
      return true;
    },
  );

  const guestCtx = makeContext({ origin: "https://e-hentai.org", scope: "guest", credentialAvailable: false });
  await assert.rejects(
    () => http.ehRequest(guestCtx, { url: "https://e-hentai.org/" }),
    (err) => err.isFlareError && err.code === "RateLimited",
  );
});

test("passive Set-Cookie rotation persists updated sk and hath_perks via CAS", async () => {
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789" },
    httpHandler(req) {
      return {
        status: 200,
        url: req.url,
        headers: {
          "content-type": ["text/html"],
          "set-cookie": [
            "sk=newskvalue123; path=/; domain=.e-hentai.org",
            "hath_perks=q.12345; path=/",
          ],
        },
        body: OK_HTML,
      };
    },
  });
  const http = await loadTsModule("src/http.ts", host);
  await http.ehRequest(makeContext({ origin: "https://e-hentai.org" }), { url: "https://e-hentai.org/" });
  assert.equal(host.credentialState.value.sk, "newskvalue123");
  assert.equal(host.credentialState.value.hathPerks, "q.12345");
});

test("WebCookie login exchanges igneous via HEAD on ExHentai and rejects mystery with Remote error", async () => {
  let mode = "ok";
  const host = createMockHost({
    httpHandler(req) {
      if (req.url === "https://e-hentai.org/uconfig.php") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: UCONFIG_OK };
      }
      if (req.url === "https://forums.e-hentai.org/index.php?showuser=123456") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: FORUM_PROFILE };
      }
      if (req.method === "HEAD" && req.url === "https://exhentai.org/") {
        if (mode === "mystery") {
          return {
            status: 200,
            url: req.url,
            headers: { "content-type": ["image/gif"], "set-cookie": ["igneous=mystery; path=/"] },
            body: "",
          };
        }
        return {
          status: 200,
          url: req.url,
          headers: { "content-type": ["text/html"], "set-cookie": ["igneous=ex_cookie_777; path=/"] },
          body: "",
        };
      }
      if (req.method === "GET" && req.url === "https://exhentai.org/") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: OK_HTML };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const auth = await loadTsModule("src/auth.ts", host);
  const ctx = makeContext({ origin: "https://exhentai.org", scope: "login", credentialAvailable: false });

  const beginRes = normalizeWire(await auth.authLoginHandlers.browser.begin({ methodId: "browser" }, ctx));
  assert.deepEqual(beginRes, {
    type: "webCookie",
    startUrl: "https://forums.e-hentai.org/index.php?act=Login",
  });

  // Missing required cookies -> pending
  const pending = normalizeWire(
    await auth.authLoginHandlers.browser.check({ cookies: { cookies: [] } }, ctx),
  );
  assert.deepEqual(pending, { type: "pending" });

  // Valid forum cookies -> auto HEAD igneous exchange -> success
  const success = normalizeWire(
    await auth.authLoginHandlers.browser.check(
      {
        userAgent: "FlareWebView/2.0",
        cookies: {
          cookies: [
            { name: "ipb_member_id", value: "123456", sourceUrl: "https://e-hentai.org/" },
            { name: "ipb_pass_hash", value: "abcdef0123456789abcdef0123456789", sourceUrl: "https://e-hentai.org/" },
          ],
        },
      },
      ctx,
    ),
  );
  assert.equal(success.type, "success");
  assert.equal(success.value.accountId, "123456");
  assert.equal(success.value.origin, "https://exhentai.org");
  assert.equal(success.value.profile.key.id, "123456");
  assert.equal(success.value.profile.key.host, "exhentai.org");
  assert.equal(success.value.profile.displayName, "Alice");
  assert.equal(success.value.credential.igneous, "ex_cookie_777");
  assert.equal(success.value.credential.userAgent, "FlareWebView/2.0");
  assert.equal(Object.keys(success.value.capabilities).length, 9);

  // mystery -> throws Remote (NOT pending, NOT nonexistent PermissionDenied)
  mode = "mystery";
  await assert.rejects(
    () =>
      auth.authLoginHandlers.browser.check(
        {
          cookies: {
            cookies: [
              { name: "ipb_member_id", value: "123456", sourceUrl: "https://e-hentai.org/" },
              { name: "ipb_pass_hash", value: "abcdef0123456789abcdef0123456789", sourceUrl: "https://e-hentai.org/" },
            ],
          },
        },
        ctx,
      ),
    (err) => err.isFlareError && err.code === "Remote",
  );
});

test("CredentialImport, sessionChallenge.complete, and accountCapabilities.negotiate work end-to-end", async () => {
  const host = createMockHost({
    initialCredential: { memberId: "123456", passHash: "abcdef0123456789abcdef0123456789" },
    httpHandler(req) {
      if (req.url === "https://e-hentai.org/uconfig.php") {
        const pass = (req.cookies || []).find((c) => c.name === "ipb_pass_hash")?.value;
        if (pass !== "abcdef0123456789abcdef0123456789") {
          return { status: 302, url: req.url, headers: { location: ["https://forums.e-hentai.org/"] }, body: "" };
        }
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: UCONFIG_OK };
      }
      if (req.url.startsWith("https://forums.e-hentai.org/")) {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: FORUM_PROFILE };
      }
      if (req.url === "https://e-hentai.org/") {
        return { status: 200, url: req.url, headers: { "content-type": ["text/html"] }, body: OK_HTML };
      }
      throw new Error(`Unexpected ${req.method} ${req.url}`);
    },
  });

  const auth = await loadTsModule("src/auth.ts", host);
  const loginCtx = makeContext({ origin: "https://e-hentai.org", scope: "login", credentialAvailable: false });

  await assert.rejects(
    () => auth.authLoginHandlers.cookie.begin({ values: { ipb_member_id: "123456", ipb_pass_hash: "wrong" } }, loginCtx),
    (err) => err.isFlareError && err.code === "AuthenticationRequired",
  );

  const imported = normalizeWire(
    await auth.authLoginHandlers.cookie.begin(
      { values: { ipb_member_id: "123456", ipb_pass_hash: "abcdef0123456789abcdef0123456789" } },
      loginCtx,
    ),
  );
  assert.equal(imported.type, "success");
  assert.equal(imported.value.accountId, "123456");

  // sessionChallenge.complete merges cf_clearance + userAgent
  const accCtx = makeContext({ origin: "https://e-hentai.org", scope: "account" });
  const pendingChallenge = normalizeWire(
    await auth.sessionChallengeService.complete({ cookies: { cookies: [] } }, accCtx),
  );
  assert.deepEqual(pendingChallenge, { type: "pending" });

  const doneChallenge = normalizeWire(
    await auth.sessionChallengeService.complete(
      {
        userAgent: "ChallengeUA/1.0",
        cookies: { cookies: [{ name: "cf_clearance", value: "cf_token_abc", sourceUrl: "https://e-hentai.org/" }] },
      },
      accCtx,
    ),
  );
  assert.deepEqual(doneChallenge, { type: "completed" });
  assert.equal(host.credentialState.value.cfClearance, "cf_token_abc");
  assert.equal(host.credentialState.value.userAgent, "ChallengeUA/1.0");

  // accountCapabilities.negotiate returns all 9 capabilities
  const negotiated = normalizeWire(await auth.accountCapabilitiesService.negotiate({ previous: { capabilities: {} } }, accCtx));
  assert.equal(Object.keys(negotiated.capabilities).length, 9);
  assert.deepEqual(negotiated.capabilities["flare.datasource.session-challenge/v1"], ["complete"]);
});
