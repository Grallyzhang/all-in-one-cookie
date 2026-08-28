import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";

// 结构化探测日志：Zeabur 等平台从容器 stdout 采集，过滤 [collect] 即可看
function probe(step: string, data: Record<string, unknown>) {
  console.log(
    JSON.stringify({ tag: "[collect]", step, ts: new Date().toISOString(), ...data }),
  );
}

// 从边缘/反代请求头提取访客 IP 与地域（pixel 沙箱拿不到，只能服务端补）
function extractGeo(request: Request) {
  const h = request.headers;
  const fwd = h.get("x-forwarded-for");
  const ip = fwd ? fwd.split(",")[0].trim() : h.get("x-real-ip");
  const country =
    h.get("cf-ipcountry") ||
    h.get("x-zeabur-ip-country") ||
    h.get("cloudfront-viewer-country") ||
    h.get("x-country-code");
  return { ip, country };
}

// 公开采集端点：来自店铺域的 beacon，需要宽松 CORS
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  return new Response("Method Not Allowed", { status: 405 });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    probe("bad_json", { ua: request.headers.get("user-agent") });
    return Response.json(
      { ok: false, error: "invalid json" },
      { status: 400, headers: CORS_HEADERS },
    );
  }

  if (!body || typeof body.eventName !== "string" || !body.eventName) {
    probe("rejected", { reason: "eventName required", shop: body?.shop });
    return Response.json(
      { ok: false, error: "eventName required" },
      { status: 400, headers: CORS_HEADERS },
    );
  }

  const page = (body.page ?? {}) as Record<string, unknown>;
  const geo = extractGeo(request);

  try {
    await prisma.rawEvent.create({
      data: {
        ip: geo.ip,
        country: geo.country,
        shop: typeof body.shop === "string" ? body.shop : null,
        vid: typeof body.vid === "string" ? body.vid : null,
        pixelClientId:
          typeof body.pixelClientId === "string" ? body.pixelClientId : null,
        eventId: typeof body.eventId === "string" ? body.eventId : null,
        eventName: body.eventName,
        pageUrl: typeof page.url === "string" ? page.url : null,
        referrer: typeof page.referrer === "string" ? page.referrer : null,
        userAgent:
          typeof (body.device as Record<string, unknown> | undefined)
            ?.userAgent === "string"
            ? ((body.device as Record<string, unknown>).userAgent as string)
            : null,
        payload: JSON.stringify(body),
        occurredAt:
          typeof body.eventTimestamp === "string"
            ? new Date(body.eventTimestamp)
            : null,
      },
    });
  } catch (error) {
    probe("db_error", { eventName: body.eventName, shop: body.shop, error: String(error) });
    return Response.json(
      { ok: false, error: "db error" },
      { status: 500, headers: CORS_HEADERS },
    );
  }

  probe("stored", {
    eventName: body.eventName,
    shop: body.shop ?? null,
    vid: typeof body.vid === "string" ? body.vid : null,
    pageUrl: page.url ?? null,
  });

  return Response.json({ ok: true }, { headers: CORS_HEADERS });
};
