import {
  extractHostFromOrigin,
  isCloudflareChallenge,
  isSadPandaResponse,
  isValidCookieValue,
  parseSetCookieHeaders,
  probeExHentaiIgneous,
  readAccountCredential,
  updateCredentialFieldsCas,
} from "./http";
import {
  EH_ORIGIN,
  EX_ORIGIN,
  EhCredential,
  FORUMS_ORIGIN,
  NEGOTIATED_ACCOUNT_CAPABILITIES,
} from "./types";

const FORUMS_LOGIN_URL = `${FORUMS_ORIGIN}/index.php?act=Login`;

function pickCookie(
  list: readonly CookieValueV1[],
  name: string,
  preferredSourceUrl?: string,
): string | undefined {
  const lower = name.toLowerCase();
  if (preferredSourceUrl) {
    for (const c of list) {
      if (c.sourceUrl === preferredSourceUrl && c.name.toLowerCase() === lower && isValidCookieValue(lower, c.value)) {
        return c.value.trim();
      }
    }
  }
  for (const c of list) {
    if (c.name.toLowerCase() === lower && isValidCookieValue(lower, c.value)) {
      return c.value.trim();
    }
  }
  return undefined;
}

function buildHeaders(userAgent?: string): Record<string, string> | undefined {
  if (userAgent && userAgent.trim()) {
    return { "User-Agent": userAgent.trim() };
  }
  return undefined;
}

async function verifyEhentaiCredentials(
  memberId: string,
  passHash: string,
  sk?: string,
  cfClearance?: string,
  userAgent?: string,
): Promise<{ sk?: string; hathPerks?: string }> {
  const cookies: { name: string; value: string }[] = [
    { name: "ipb_member_id", value: memberId },
    { name: "ipb_pass_hash", value: passHash },
  ];
  if (isValidCookieValue("sk", sk)) cookies.push({ name: "sk", value: sk });
  if (isValidCookieValue("cf_clearance", cfClearance)) cookies.push({ name: "cf_clearance", value: cfClearance });

  let res: HttpResponseV1;
  try {
    res = await flare.http.request({
      method: "GET",
      url: `${EH_ORIGIN}/uconfig.php`,
      redirect: "manual",
      cookies,
      headers: buildHeaders(userAgent),
    });
  } catch {
    throw flare.error({
      code: "Network",
      message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
    });
  }

  if (isCloudflareChallenge(res)) {
    throw flare.error({
      code: "RateLimited",
      message: { key: "error.cloudflare", fallback: "需要完成 Cloudflare 验证以继续访问" },
    });
  }

  if (res.status !== 200 || !res.body.includes('id="nb"') || res.body.includes("You must be logged in")) {
    throw flare.error({
      code: "AuthenticationRequired",
      message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
    });
  }

  const rotated = parseSetCookieHeaders(res.headers["set-cookie"]);
  return {
    sk: isValidCookieValue("sk", rotated.sk) ? rotated.sk : sk,
    hathPerks: isValidCookieValue("hath_perks", rotated.hath_perks) ? rotated.hath_perks : undefined,
  };
}

async function fetchForumProfile(
  memberId: string,
  passHash: string,
  userAgent?: string,
): Promise<{ username: string; avatarUrl?: string }> {
  const fallbackName = `User #${memberId}`;
  try {
    const res = await flare.http.request({
      method: "GET",
      url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(memberId)}`,
      cookies: [
        { name: "ipb_member_id", value: memberId },
        { name: "ipb_pass_hash", value: passHash },
      ],
      headers: buildHeaders(userAgent),
    });
    if (res.status !== 200 || !res.body) return { username: fallbackName };
    const extracted = await flare.html.extract({
      html: res.body,
      baseUrl: `${FORUMS_ORIGIN}/`,
      spec: {
        name: { selector: "#profilename, .maintitle, .ipsUserPhotoLink", extract: "text" },
        avatar: { selector: "img.avatar, #profilename img, .photo", extract: "attr", name: "src", absoluteUrl: true },
      },
    });
    const rawName = typeof extracted.name === "string" ? extracted.name.trim() : "";
    const username = rawName && rawName.length <= 120 ? rawName : fallbackName;
    const rawAvatar = typeof extracted.avatar === "string" ? extracted.avatar.trim() : "";
    const avatarUrl = /^https:\/\//i.test(rawAvatar) ? rawAvatar : undefined;
    return { username, avatarUrl };
  } catch {
    return { username: fallbackName };
  }
}

export async function verifyAndBuildLoginSuccess(
  context: PluginInvocationContextV1,
  raw: {
    memberId: string;
    passHash: string;
    igneous?: string;
    sk?: string;
    hathPerks?: string;
    cfClearance?: string;
    userAgent?: string;
  },
): Promise<LoginTransitionV1> {
  const memberId = raw.memberId.trim();
  const passHash = raw.passHash.trim();
  if (!isValidCookieValue("ipb_member_id", memberId) || !isValidCookieValue("ipb_pass_hash", passHash)) {
    throw flare.error({
      code: "Validation",
      message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
    });
  }

  const verifiedEh = await verifyEhentaiCredentials(memberId, passHash, raw.sk, raw.cfClearance, raw.userAgent);
  let sk = verifiedEh.sk;
  let hathPerks = raw.hathPerks || verifiedEh.hathPerks;
  let igneous = isValidCookieValue("igneous", raw.igneous) ? raw.igneous : undefined;

  if (context.origin === EX_ORIGIN) {
    if (!igneous) {
      const probe = await probeExHentaiIgneous(
        { memberId, passHash, sk, hathPerks, cfClearance: raw.cfClearance, userAgent: raw.userAgent },
        true,
      );
      if (probe.isCloudflare) {
        throw flare.error({
          code: "RateLimited",
          message: { key: "error.cloudflare", fallback: "需要完成 Cloudflare 验证以继续访问" },
        });
      }
      if (!probe.ok || !probe.igneous) {
        throw flare.error({
          code: "Remote",
          message: {
            key: "error.exAccessDenied",
            fallback: "当前账号或 IP 暂无 ExHentai 访问权限（收到 igneous=mystery），可改用 Cookie 导入粘贴可用 igneous",
          },
        });
      }
      igneous = probe.igneous;
      if (probe.sk) sk = probe.sk;
      if (probe.hathPerks) hathPerks = probe.hathPerks;
    }

    // Verify ExHentai responds with real HTML (not Sad Panda or Cloudflare).
    let exCheck;
    try {
      exCheck = await probeExHentaiIgneous(
        { memberId, passHash, sk, hathPerks, cfClearance: raw.cfClearance, userAgent: raw.userAgent },
        false,
        igneous,
      );
    } catch {
      throw flare.error({
        code: "Network",
        message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
      });
    }
    if (exCheck.isCloudflare) {
      throw flare.error({
        code: "RateLimited",
        message: { key: "error.cloudflare", fallback: "需要完成 Cloudflare 验证以继续访问" },
      });
    }
    if (exCheck.isSadPanda || exCheck.isMystery) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.exAccessDenied",
          fallback: "当前账号或 IP 暂无 ExHentai 访问权限（收到 igneous=mystery），可改用 Cookie 导入粘贴可用 igneous",
        },
      });
    }
    if (exCheck.igneous) igneous = exCheck.igneous;
    if (exCheck.sk) sk = exCheck.sk;
    if (exCheck.hathPerks) hathPerks = exCheck.hathPerks;

    let exHtml: HttpResponseV1;
    try {
      exHtml = await flare.http.request({
        method: "GET",
        url: `${EX_ORIGIN}/`,
        cookies: [
          { name: "ipb_member_id", value: memberId },
          { name: "ipb_pass_hash", value: passHash },
          { name: "igneous", value: igneous },
          ...(isValidCookieValue("sk", sk) ? [{ name: "sk", value: sk }] : []),
          ...(isValidCookieValue("cf_clearance", raw.cfClearance)
            ? [{ name: "cf_clearance", value: raw.cfClearance }]
            : []),
        ],
        headers: buildHeaders(raw.userAgent),
      });
    } catch {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.exAccessDenied",
          fallback: "当前账号或 IP 暂无 ExHentai 访问权限（收到 igneous=mystery），可改用 Cookie 导入粘贴可用 igneous",
        },
      });
    }
    if (isCloudflareChallenge(exHtml)) {
      throw flare.error({
        code: "RateLimited",
        message: { key: "error.cloudflare", fallback: "需要完成 Cloudflare 验证以继续访问" },
      });
    }
    if (isSadPandaResponse(`${EX_ORIGIN}/`, exHtml) || !exHtml.body.includes('id="nb"')) {
      throw flare.error({
        code: "Remote",
        message: {
          key: "error.exAccessDenied",
          fallback: "当前账号或 IP 暂无 ExHentai 访问权限（收到 igneous=mystery），可改用 Cookie 导入粘贴可用 igneous",
        },
      });
    }
  }

  const forum = await fetchForumProfile(memberId, passHash, raw.userAgent);
  const host = extractHostFromOrigin(context.origin);
  const credential: EhCredential = {
    memberId,
    passHash,
    ...(igneous ? { igneous } : {}),
    ...(isValidCookieValue("sk", sk) ? { sk } : {}),
    ...(isValidCookieValue("hath_perks", hathPerks) ? { hathPerks } : {}),
    ...(isValidCookieValue("cf_clearance", raw.cfClearance) ? { cfClearance: raw.cfClearance } : {}),
    ...(raw.userAgent && raw.userAgent.trim() ? { userAgent: raw.userAgent.trim() } : {}),
    username: forum.username,
    ...(forum.avatarUrl ? { avatarUrl: forum.avatarUrl } : {}),
  };

  const profile: ProfileV1 = {
    key: { id: memberId, host },
    handle: forum.username,
    displayName: forum.username,
    ...(forum.avatarUrl ? { avatarUrl: forum.avatarUrl } : {}),
    url: `${FORUMS_ORIGIN}/index.php?showuser=${encodeURIComponent(memberId)}`,
  };

  return {
    type: "success",
    value: {
      accountId: memberId,
      origin: context.origin,
      credential: credential as unknown as JsonValue,
      profile,
      capabilities: NEGOTIATED_ACCOUNT_CAPABILITIES,
    },
  };
}

export const authLoginHandlers: Record<string, LoginServiceV1> = {
  browser: {
    begin() {
      return {
        type: "webCookie",
        startUrl: FORUMS_LOGIN_URL,
      };
    },
    async check(request: CookieCheckRequestV1, context: PluginInvocationContextV1): Promise<LoginTransitionV1> {
      const list = request.cookies?.cookies || [];
      const memberId = pickCookie(list, "ipb_member_id", `${EH_ORIGIN}/`);
      const passHash = pickCookie(list, "ipb_pass_hash", `${EH_ORIGIN}/`);
      if (!isValidCookieValue("ipb_member_id", memberId) || !isValidCookieValue("ipb_pass_hash", passHash)) {
        return { type: "pending" };
      }
      const igneous = pickCookie(list, "igneous", `${context.origin}/`);
      const sk = pickCookie(list, "sk", `${context.origin}/`) || pickCookie(list, "sk", `${EH_ORIGIN}/`);
      const hathPerks = pickCookie(list, "hath_perks", `${EH_ORIGIN}/`);
      const cfClearance = pickCookie(list, "cf_clearance", `${context.origin}/`);
      return verifyAndBuildLoginSuccess(context, {
        memberId,
        passHash,
        igneous,
        sk,
        hathPerks,
        cfClearance,
        userAgent: request.userAgent,
      });
    },
  },
  cookie: {
    async begin(request: LoginBeginRequestV1, context: PluginInvocationContextV1): Promise<LoginTransitionV1> {
      const values = request.values || {};
      return verifyAndBuildLoginSuccess(context, {
        memberId: values.ipb_member_id || "",
        passHash: values.ipb_pass_hash || "",
        igneous: values.igneous || undefined,
        sk: values.sk || undefined,
      });
    },
  },
};

export const sessionChallengeService = {
  async complete(
    request: SessionChallengeCompleteRequestV1,
    context: PluginInvocationContextV1,
  ): Promise<SessionChallengeResultV1> {
    const list = request.cookies?.cookies || [];
    const cfClearance = pickCookie(list, "cf_clearance", `${context.origin}/`);
    if (!isValidCookieValue("cf_clearance", cfClearance)) {
      return { type: "pending" };
    }

    const credSnap = await readAccountCredential(context);
    if (!credSnap) {
      throw flare.error({
        code: "AuthenticationRequired",
        message: { key: "error.authRequired", fallback: "登录凭证无效或已过期，请重新登录或导入有效 Cookie" },
      });
    }

    const patch: Partial<EhCredential> = { cfClearance };
    if (request.userAgent && request.userAgent.trim()) {
      patch.userAgent = request.userAgent.trim();
    }
    const merged = (await updateCredentialFieldsCas(patch)) ?? { ...credSnap.credential, ...patch };

    // Verify target origin now passes Cloudflare
    const cookies: { name: string; value: string }[] = [
      { name: "ipb_member_id", value: merged.memberId },
      { name: "ipb_pass_hash", value: merged.passHash },
      { name: "cf_clearance", value: cfClearance },
    ];
    if (context.origin === EX_ORIGIN && isValidCookieValue("igneous", merged.igneous)) {
      cookies.push({ name: "igneous", value: merged.igneous });
    }
    if (isValidCookieValue("sk", merged.sk)) {
      cookies.push({ name: "sk", value: merged.sk });
    }

    let check: HttpResponseV1;
    try {
      check = await flare.http.request({
        method: "GET",
        url: `${context.origin}/`,
        cookies,
        headers: buildHeaders(merged.userAgent),
      });
    } catch {
      if (context.origin === EX_ORIGIN) {
        throw flare.error({
          code: "AuthenticationRequired",
          message: { key: "error.sadPanda", fallback: "ExHentai 会话已失效（Sad Panda），请重新登录或导入有效 igneous" },
        });
      }
      throw flare.error({
        code: "Network",
        message: { key: "error.network", fallback: "网络请求失败，请检查网络连接或代理设置" },
      });
    }
    if (isCloudflareChallenge(check)) {
      return { type: "pending" };
    }
    if (isSadPandaResponse(`${context.origin}/`, check)) {
      throw flare.error({
        code: "AuthenticationRequired",
        message: { key: "error.sadPanda", fallback: "ExHentai 会话已失效（Sad Panda），请重新登录或导入有效 igneous" },
      });
    }
    return { type: "completed" };
  },
};

export const accountCapabilitiesService = {
  async negotiate(): Promise<{ capabilities: Record<string, string[]> }> {
    return { capabilities: NEGOTIATED_ACCOUNT_CAPABILITIES };
  },
};
