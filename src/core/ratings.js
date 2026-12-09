export function normalizeTitle(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[\u2122\u00ae\u00a9:：'"`\u2018\u2019\u201c\u201d()[\]{}.,，。!！?？\-_\s]/g, "")
    .replace(/demo|试玩版|试用版|ost|soundtrack|原声带/g, "");
}

export function scoreName(query, candidate) {
  const q = normalizeTitle(query);
  const c = normalizeTitle(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  if (c.includes(q) || q.includes(c)) return 80;

  const qChars = new Set([...q]);
  let overlap = 0;
  for (const char of c) {
    if (qChars.has(char)) overlap += 1;
  }
  return Math.round((overlap / Math.max(q.length, c.length)) * 70);
}

export function exactTitleBoost(query, candidate) {
  return normalizeTitle(query) === normalizeTitle(candidate) ? 45 : 0;
}

export function secondaryTitlePenalty(name) {
  const value = String(name || "").toLowerCase();
  const secondaryTerms = [
    "redmod",
    "bonus content",
    "soundtrack",
    "demo",
    "dlc",
    "ost"
  ];

  return secondaryTerms.some((term) => value.includes(term)) ? 55 : 0;
}

export async function fetchJson(url, headers = {}, options = {}) {
  const timeoutMs = Number(options.timeoutMs || 15000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "user-agent": "Mozilla/5.0 Game-Tier/1.0",
        accept: "application/json,text/plain,*/*",
        ...headers
      }
    });
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`timeout from ${url.hostname}`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new Error(`${response.status} from ${url.hostname}`);
  }

  return response.json();
}

function normalizeRatingCount(value) {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : null;
}

// Steam 商店旧接口（store.steampowered.com/api/storesearch + /appreviews）
// 在数据中心 IP（Cloudflare Worker / 服务器）下会被 302 重定向到商店首页，
// 拿到 HTML 而非 JSON。改用官方 Store Web API（api.steampowered.com），
// 与 flysheep-game-rating 插件 v0.2.2 的修复一致。
const STEAM_LABELS = {
  "Overwhelmingly Positive": "好评如潮",
  "Very Positive": "特别好评",
  "Positive": "好评",
  "Mostly Positive": "多半好评",
  "Mixed": "褒贬不一",
  "Mostly Negative": "多半差评",
  "Negative": "差评",
  "Very Negative": "特别差评",
  "Overwhelmingly Negative": "差评如潮",
  "No user reviews": "暂无用户评测"
};

function isAsciiQuery(value) {
  return /^[\x00-\x7F]+$/.test(String(value || "").trim());
}

function extractStoreSlug(item) {
  if (item?.store_url_slug) return String(item.store_url_slug);
  const path = String(item?.store_url_path || "");
  const match = path.match(/^app\/\d+\/([^/?#]+)/i);
  return match ? match[1] : "";
}

function parseStoreItemReviews(item) {
  const summary = item?.reviews?.summary_filtered;
  if (!summary) return null;
  const total = Number(summary.review_count || 0);
  const rawPercent = summary.percent_positive;
  const score =
    total > 0 &&
    rawPercent !== null &&
    rawPercent !== undefined &&
    rawPercent !== "" &&
    Number.isFinite(Number(rawPercent))
      ? Number(rawPercent)
      : null;
  const rawLabel = summary.review_score_label || "";
  const label = STEAM_LABELS[rawLabel] || rawLabel || "暂无用户评测";

  return {
    appid: Number(item.appid),
    name: item.name || "",
    label,
    positive: 0,
    negative: 0,
    total,
    score
  };
}

export async function searchSteam(query, options = {}) {
  const requestJson = options.fetchJson || fetchJson;
  const url = new URL("https://api.steampowered.com/IStoreQueryService/SearchSuggestions/v1/");
  url.searchParams.set(
    "input_json",
    JSON.stringify({
      search_term: query,
      max_results: 15,
      context: {
        language: isAsciiQuery(query) ? "english" : "schinese",
        country_code: "US"
      },
      data_request: {
        include_reviews: true
      }
    })
  );

  const data = await requestJson(url);
  const items = Array.isArray(data?.response?.store_items) ? data.response.store_items : [];
  const ranked = items
    .filter((item) => item?.appid && item?.name && (item.type === undefined || item.type === 0))
    .map((item, index) => {
      const slug = extractStoreSlug(item);
      const slugName = slug ? slug.replace(/_/g, " ") : "";
      const bestNameScore = Math.max(
        scoreName(query, item.name),
        slugName ? scoreName(query, slugName) : 0
      );
      const bestExactBoost = Math.max(
        exactTitleBoost(query, item.name),
        slugName ? exactTitleBoost(query, slugName) : 0
      );

      return {
        ...item,
        id: Number(item.appid),
        reviews: parseStoreItemReviews(item),
        matchScore:
          bestNameScore +
          bestExactBoost +
          Math.max(0, 90 - index * 20) -
          secondaryTitlePenalty(item.name)
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore);

  return ranked[0] || null;
}

export async function getSteamReviews(appid, options = {}) {
  const requestJson = options.fetchJson || fetchJson;
  const url = new URL("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/");
  url.searchParams.set(
    "input_json",
    JSON.stringify({
      ids: [{ appid: Number(appid) }],
      context: {
        language: "schinese",
        country_code: "US"
      },
      data_request: {
        include_reviews: true
      }
    })
  );

  const data = await requestJson(url);
  const item = Array.isArray(data?.response?.store_items) ? data.response.store_items[0] : null;
  const parsed = item ? parseStoreItemReviews(item) : null;
  if (!parsed) throw new Error(`Steam 未返回评测数据 (appid ${appid})`);
  return parsed;
}

export async function searchHeybox(query, steamAppid, options = {}) {
  const requestJson = options.fetchJson || fetchJson;
  const url = new URL("https://api.xiaoheihe.cn/game/search/");
  url.searchParams.set("os_type", "web");
  url.searchParams.set("version", "999.0.0");
  url.searchParams.set("q", query);

  // 小黑盒搜索接口已要求登录（status: "login"）。浏览器插件靠用户登录态
  // (credentials: "include") 解决；服务端没有登录态，只能靠可选的
  // heyboxCookie（Worker secret HEYBOX_COOKIE / 环境变量）传入。
  const headers = { referer: "https://www.xiaoheihe.cn/" };
  if (options.heyboxCookie) headers.cookie = options.heyboxCookie;

  const data = await requestJson(url, headers);
  if (data?.status === "login") {
    const err = new Error(data.msg || "请登录后使用该功能");
    err.code = "HEYBOX_LOGIN_REQUIRED";
    throw err;
  }
  if (data?.status && data.status !== "ok") {
    throw new Error(data.msg || data.status);
  }

  const games = Array.isArray(data.result?.games) ? data.result.games : [];
  const ranked = games
    .filter((game) => game?.name && (game.score || game.score_desc))
    .map((game) => {
      const appid = Number(game.steam_appid || game.appid || 0);
      const exactAppid = steamAppid && appid === Number(steamAppid);
      const typeBoost = game.type === "game" ? 12 : 0;
      const platformBoost =
        Array.isArray(game.platforms) && game.platforms.includes("steam") ? 8 : 0;
      return {
        ...game,
        matchScore:
          (exactAppid ? 120 : 0) + scoreName(query, game.name) + typeBoost + platformBoost
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore);

  const match = ranked[0] || null;
  if (!match) return null;

  return {
    appid: match.appid || null,
    steamAppid: match.steam_appid || null,
    name: match.name,
    score: match.score || null,
    scoreText: match.score || match.score_desc || null,
    ratingCount: normalizeRatingCount(match.rating_count ?? match.comment_count),
    matchedBy: Number(match.steam_appid || match.appid || 0) === Number(steamAppid) ? "appid" : "name"
  };
}

export async function getRatings(query, options = {}) {
  let steamApp = null;
  let steamSearchError = null;
  try {
    steamApp = await searchSteam(query, options);
  } catch (error) {
    steamSearchError = error;
  }

  const appid = steamApp?.id || null;

  const [steamReviews, heybox] = await Promise.allSettled([
    // SearchSuggestions 已带评测摘要时直接用，省一次 GetItems 请求
    steamApp?.reviews
      ? Promise.resolve(steamApp.reviews)
      : appid
        ? getSteamReviews(appid, options)
        : Promise.resolve(null),
    searchHeybox(query, appid, options)
  ]);

  return {
    query,
    matched: steamApp
      ? {
          appid,
          name: steamApp.name,
          matchScore: steamApp.matchScore
        }
      : null,
    steam: steamReviews.status === "fulfilled" ? steamReviews.value : null,
    heybox: heybox.status === "fulfilled" ? heybox.value : null,
    errors: {
      steam:
        steamReviews.status === "rejected"
          ? steamReviews.reason.message
          : steamSearchError?.message || null,
      heybox: heybox.status === "rejected" ? heybox.reason.message : null
    },
    fetchedAt: new Date().toISOString()
  };
}
