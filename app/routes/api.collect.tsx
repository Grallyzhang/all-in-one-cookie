import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";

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
    return Response.json(
      { ok: false, error: "invalid json" },
      { status: 400, headers: CORS_HEADERS },
    );
  }

  if (!body || typeof body.eventName !== "string" || !body.eventName) {
    return Response.json(
      { ok: false, error: "eventName required" },
      { status: 400, headers: CORS_HEADERS },
    );
  }

  const page = (body.page ?? {}) as Record<string, unknown>;

  try {
    await prisma.rawEvent.create({
      data: {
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
    return Response.json(
      { ok: false, error: "db error" },
      { status: 500, headers: CORS_HEADERS },
    );
  }

  return Response.json({ ok: true }, { headers: CORS_HEADERS });
};
