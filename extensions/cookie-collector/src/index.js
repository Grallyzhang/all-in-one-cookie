import { register } from "@shopify/web-pixels-extension";

// ---- 常量 ----

const VID_COOKIE = "_ac_vid"; // 我们自种的 visitor ID
const ATTR_COOKIE = "_ac_attr"; // 落地页来源信号持久化（first/last touch）
const VID_MAX_AGE = 60 * 60 * 24 * 400; // 400 天（浏览器 cookie 最大寿命上限）

// 新版 admin 不向商户暴露 app pixel settings 表单，endpoint 内置；settings.endpoint 仅作覆盖兜底
const DEFAULT_ENDPOINT = "https://allinonecookie.zeabur.app/api/collect";

// 每次发布递增：探测页 _pixel_loaded 心跳可据此确认店铺端运行的版本
const PIXEL_VERSION = "2026-08-28.6";

const LOG_TAG = "[cookie-collector]";

// 需要冗余读取的第三方身份标识
const ID_COOKIES = ["_shopify_y", "_shopify_s", "_fbp", "_fbc", "_ga"];

// 广告 clickID 参数清单
const CLICK_ID_PARAMS = [
  "fbclid", // Meta
  "gclid", // Google
  "ttclid", // TikTok
  "msclkid", // Bing
  "twclid", // X/Twitter
  "pinclk", // Pinterest
  "li_fat_id", // LinkedIn
  "snap_click_id", // Snapchat（部分集成为 ScCid）
];

const UTM_PARAMS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
];

// 订阅的 Shopify 标准事件（覆盖浏览→加购→结账→成交全链路）
const SUBSCRIBED_EVENTS = [
  "page_viewed",
  "product_viewed",
  "collection_viewed",
  "search_submitted",
  "product_added_to_cart",
  "product_removed_from_cart",
  "cart_viewed",
  "checkout_started",
  "checkout_contact_info_submitted",
  "checkout_address_info_submitted",
  "checkout_shipping_info_submitted",
  "payment_info_submitted",
  "checkout_completed",
];

// ---- 工具函数 ----

function parseAttribution(locationHref) {
  const result = { utm: {}, clickIds: {} };
  try {
    const url = new URL(locationHref);
    for (const key of UTM_PARAMS) {
      const value = url.searchParams.get(key);
      if (value) result.utm[key] = value;
    }
    for (const key of CLICK_ID_PARAMS) {
      const value = url.searchParams.get(key);
      if (value) result.clickIds[key] = value;
    }
  } catch (e) {
    // URL 解析失败则留空
  }
  return result;
}

function getTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch (e) {
    return null;
  }
}

// ---- 主注册 ----

register(({ analytics, browser, settings, init }) => {
  // 沙箱强制 HTTPS（InsecureUrlError），settings 里若存了 http 地址在此兜底升级
  const rawEndpoint = (settings && settings.endpoint) || DEFAULT_ENDPOINT;
  const endpoint = rawEndpoint.replace(/^http:\/\//i, "https://");

  // 沙箱能力探测：诊断信息直接打在浏览器 Console（来源 web-pixel-sandbox）
  console.log(LOG_TAG, "loaded", PIXEL_VERSION, {
    endpoint,
    hasSendBeacon: !!(browser && typeof browser.sendBeacon === "function"),
    hasFetch: typeof fetch === "function",
  });

  function currentHost() {
    try {
      return init?.context?.window?.location?.hostname || null;
    } catch (e) {
      return null;
    }
  }

  // 统一上报通道：fetch 为主（沙箱 beacon 跨域静默丢弃，实测不可用），beacon 仅兜底
  async function sendPayload(body) {
    try {
      if (typeof fetch === "function") {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body,
        });
        console.log(LOG_TAG, "fetch ok", resp.status);
        return true;
      }
      console.warn(LOG_TAG, "no fetch in sandbox, fallback to beacon");
    } catch (e) {
      console.warn(LOG_TAG, "fetch error", String(e), "fallback to beacon");
    }
    try {
      if (browser && typeof browser.sendBeacon === "function") {
        const ok = await browser.sendBeacon(endpoint, body);
        console.log(LOG_TAG, "beacon result", ok);
        return ok;
      }
      console.error(LOG_TAG, "no beacon in sandbox");
    } catch (e) {
      console.error(LOG_TAG, "beacon error", String(e));
    }
    return false;
  }

  // 调试专用上报：心跳/错误直接进探测页，无需 F12 与服务器日志
  function reportDebug(eventName, extra) {
    try {
      sendPayload(
        JSON.stringify({
          schemaVersion: 1,
          pixelVersion: PIXEL_VERSION,
          eventName,
          eventTimestamp: new Date().toISOString(),
          shop: currentHost(),
          page: { url: init?.context?.window?.location?.href || null },
          ...(extra || {}),
        }),
      ).catch((e) => console.error(LOG_TAG, "reportDebug failed", String(e)));
    } catch (e) {
      // 调试上报失败只能静默
    }
  }

  // pixel 加载心跳：探测页看到它 = 店铺端正在运行此版本
  reportDebug("_pixel_loaded", { data: { endpointHost: new URL(endpoint).host } });

  async function ensureVid() {
    let vid = null;
    try {
      vid = await browser.cookie.get(VID_COOKIE);
    } catch (e) {
      // 读失败按无 cookie 处理
    }
    if (!vid) {
      vid = crypto.randomUUID();
      try {
        await browser.cookie.set(
          `${VID_COOKIE}=${vid}; Path=/; Max-Age=${VID_MAX_AGE}; SameSite=Lax`,
        );
      } catch (e) {
        // 种 cookie 失败不阻断事件上报
      }
    }
    return vid;
  }

  // 来源信号持久化：URL 参数只在落地页出现一次，存进 cookie 后每个事件都带上
  // first = 首次带参落地（只写一次，不覆盖）；last = 最近一次带参落地（每次覆盖）
  async function resolveAttribution(current, pageUrl) {
    const hasNew =
      Object.keys(current.utm).length > 0 ||
      Object.keys(current.clickIds).length > 0;

    let stored = null;
    try {
      const raw = await browser.cookie.get(ATTR_COOKIE);
      if (raw) stored = JSON.parse(decodeURIComponent(raw));
    } catch (e) {
      // 读失败按无存储处理
    }

    const now = new Date().toISOString();
    const landing = hasNew ? { ...current, landingUrl: pageUrl, at: now } : null;
    const next = {
      first: (stored && stored.first) || landing,
      last: landing || (stored && stored.last) || null,
    };

    // 有新参数 或 首次写入时才更新 cookie，避免每个事件都写
    if (landing || (!stored && (next.first || next.last))) {
      try {
        await browser.cookie.set(
          `${ATTR_COOKIE}=${encodeURIComponent(JSON.stringify(next))}; Path=/; Max-Age=${VID_MAX_AGE}; SameSite=Lax`,
        );
      } catch (e) {
        // 写失败不阻断事件上报
      }
    }
    return { current, first: next.first, last: next.last };
  }

  async function readIdentityCookies() {
    const cookies = {};
    for (const name of ID_COOKIES) {
      try {
        const value = await browser.cookie.get(name);
        if (value) cookies[name] = value;
      } catch (e) {
        // 单个读取失败忽略
      }
    }
    return cookies;
  }

  function buildContextSnapshot(event) {
    const ctx = event.context || {};
    const doc = ctx.document || {};
    const nav = ctx.navigator || {};
    const win = ctx.window || {};
    const loc = doc.location || win.location || {};

    return {
      page: {
        url: loc.href || null,
        host: loc.hostname || null,
        path: loc.pathname || null,
        title: doc.title || null,
        referrer: doc.referrer || null,
      },
      device: {
        userAgent: nav.userAgent || null,
        language: nav.language || null,
        languages: nav.languages || null,
        cookieEnabled: nav.cookieEnabled ?? null,
        screenWidth: win.screen?.width ?? null,
        screenHeight: win.screen?.height ?? null,
        viewportWidth: win.innerWidth ?? null,
        viewportHeight: win.innerHeight ?? null,
        timezone: getTimezone(),
      },
    };
  }

  for (const eventName of SUBSCRIBED_EVENTS) {
    analytics.subscribe(eventName, async (event) => {
      try {
        const vid = await ensureVid();
        const identityCookies = await readIdentityCookies();
        const snapshot = buildContextSnapshot(event);
        const attribution = await resolveAttribution(
          parseAttribution(snapshot.page.url || ""),
          snapshot.page.url || null,
        );

        const payload = {
          schemaVersion: 1,
          pixelVersion: PIXEL_VERSION,
          vid,
          pixelClientId: event.clientId || null,
          eventId: event.id || null,
          eventName: event.name || eventName,
          eventTimestamp: event.timestamp || null,
          seq: event.seq ?? null,
          shop: snapshot.page.host || null,
          ...snapshot,
          attribution,
          identityCookies,
          // 标准事件原始负载（cart token / checkout token / 商品 / 订单信息都在里面）
          data: event.data ?? null,
        };

        await sendPayload(JSON.stringify(payload));
      } catch (e) {
        // 探测阶段：事件处理异常上报到探测页，不阻断页面
        reportDebug("_pixel_error", {
          data: { source: eventName, error: String((e && e.message) || e) },
        });
      }
    });
  }
});
