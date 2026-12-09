import assert from "node:assert/strict";
import { test } from "node:test";
import { getRatings } from "../src/core/ratings.js";

const SEARCH_PATH = "/IStoreQueryService/SearchSuggestions/v1/";
const ITEMS_PATH = "/IStoreBrowseService/GetItems/v1/";

function storeItem(appid, name, summary) {
  const item = { appid, name, type: 0 };
  if (summary) item.reviews = { summary_filtered: summary };
  return item;
}

test("getRatings combines Steam search, Steam reviews, and Heybox rating", async () => {
  const calls = [];
  const fetchJson = async (url) => {
    calls.push(String(url));

    if (url.hostname === "api.steampowered.com" && url.pathname === SEARCH_PATH) {
      return {
        response: {
          store_items: [
            storeItem(1145350, "Hades II", {
              review_count: 1000,
              percent_positive: 95,
              review_score_label: "好评如潮"
            }),
            storeItem(1145360, "Hades", {
              review_count: 100,
              percent_positive: 98,
              review_score_label: "好评如潮"
            })
          ]
        }
      };
    }

    if (url.hostname === "api.xiaoheihe.cn" && url.pathname === "/game/search/") {
      return {
        status: "ok",
        result: {
          games: [
            {
              appid: 1145360,
              steam_appid: 1145360,
              name: "哈迪斯",
              score: "9.4",
              comment_count: 12013,
              platforms: ["steam"],
              type: "game"
            }
          ]
        }
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };
  let fetchTextCalls = 0;
  const fetchText = async () => {
    fetchTextCalls += 1;
    throw new Error("page scraping must not be used");
  };

  const data = await getRatings("Hades", { fetchJson, fetchText });

  assert.equal(data.matched.appid, 1145360);
  assert.equal(data.steam.score, 98);
  assert.equal(data.steam.label, "好评如潮");
  assert.equal(data.steam.total, 100);
  assert.equal(data.heybox.scoreText, "9.4");
  assert.equal(data.heybox.ratingCount, 12013);
  assert.equal(data.heybox.matchedBy, "appid");
  assert.equal(fetchTextCalls, 0);
  assert.deepEqual(data.errors, {
    steam: null,
    heybox: null
  });
  // SearchSuggestions 已带评测摘要，不再单独请求 GetItems
  assert.equal(calls.length, 2);
});

test("getRatings falls back to GetItems when search results lack reviews", async () => {
  const fetchJson = async (url) => {
    if (url.hostname === "api.steampowered.com" && url.pathname === SEARCH_PATH) {
      return { response: { store_items: [storeItem(1145360, "Hades")] } };
    }

    if (url.hostname === "api.steampowered.com" && url.pathname === ITEMS_PATH) {
      return {
        response: {
          store_items: [
            storeItem(1145360, "Hades", {
              review_count: 100,
              percent_positive: 98,
              review_score_label: "Overwhelmingly Positive"
            })
          ]
        }
      };
    }

    if (url.hostname === "api.xiaoheihe.cn") {
      return { status: "ok", result: { games: [] } };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const data = await getRatings("Hades", { fetchJson });

  assert.equal(data.matched.appid, 1145360);
  assert.equal(data.steam.score, 98);
  assert.equal(data.steam.label, "好评如潮");
  assert.equal(data.heybox, null);
  assert.deepEqual(data.errors, { steam: null, heybox: null });
});

test("getRatings preserves per-source errors without failing the whole lookup", async () => {
  const fetchJson = async (url) => {
    if (url.hostname === "api.steampowered.com" && url.pathname === SEARCH_PATH) {
      return { response: { store_items: [storeItem(1145360, "Hades")] } };
    }

    if (url.hostname === "api.steampowered.com" && url.pathname === ITEMS_PATH) {
      throw new Error("steam reviews failed");
    }

    if (url.hostname === "api.xiaoheihe.cn") {
      throw new Error("heybox failed");
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const data = await getRatings("Hades", { fetchJson });

  assert.equal(data.matched.appid, 1145360);
  assert.equal(data.steam, null);
  assert.equal(data.heybox, null);
  assert.deepEqual(data.errors, {
    steam: "steam reviews failed",
    heybox: "heybox failed"
  });
});

test("getRatings keeps Heybox results when Steam search is unavailable", async () => {
  const fetchJson = async (url) => {
    if (url.hostname === "api.steampowered.com") {
      throw new Error("steam search failed");
    }

    if (url.hostname === "api.xiaoheihe.cn") {
      return {
        status: "ok",
        result: {
          games: [
            {
              appid: 1145360,
              steam_appid: 1145360,
              name: "哈迪斯",
              score: "9.4",
              platforms: ["steam"],
              type: "game"
            }
          ]
        }
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const data = await getRatings("Hades", { fetchJson });

  assert.equal(data.matched, null);
  assert.equal(data.steam, null);
  assert.equal(data.heybox.scoreText, "9.4");
  assert.deepEqual(data.errors, {
    steam: "steam search failed",
    heybox: null
  });
});

test("getRatings reports Heybox login requirement instead of silent empty result", async () => {
  const fetchJson = async (url) => {
    if (url.hostname === "api.steampowered.com" && url.pathname === SEARCH_PATH) {
      return {
        response: {
          store_items: [
            storeItem(4570720, "龙之剑:觉醒", {
              review_count: 11974,
              percent_positive: 88,
              review_score_label: "特别好评"
            })
          ]
        }
      };
    }

    if (url.hostname === "api.xiaoheihe.cn") {
      return { status: "login", msg: "请登录后使用该功能", result: {} };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const data = await getRatings("龙之剑 觉醒", { fetchJson });

  assert.equal(data.matched.appid, 4570720);
  assert.equal(data.steam.score, 88);
  assert.equal(data.steam.label, "特别好评");
  assert.equal(data.heybox, null);
  assert.equal(data.errors.heybox, "请登录后使用该功能");
});
