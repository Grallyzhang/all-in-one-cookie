import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticateApi } from "../api-auth.server";

function safeParse(json: string) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// GET /api/events：原始事件列表查询（分页 + 维度过滤）
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const authError = await authenticateApi(request);
  if (authError) return authError;

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop") || undefined;
  const vid = url.searchParams.get("vid") || undefined;
  const eventName = url.searchParams.get("event_name") || undefined;
  const startTime = url.searchParams.get("start_time");
  const endTime = url.searchParams.get("end_time");
  const withPayload = url.searchParams.get("with_payload") === "1";
  const pageIndex = Math.max(
    1,
    Number(url.searchParams.get("page_index")) || 1,
  );
  const pageSize = Math.min(
    500,
    Math.max(1, Number(url.searchParams.get("page_size")) || 50),
  );

  const where = {
    ...(shop ? { shop } : {}),
    ...(vid ? { vid } : {}),
    ...(eventName ? { eventName } : {}),
    ...(startTime || endTime
      ? {
          receivedAt: {
            ...(startTime ? { gte: new Date(startTime) } : {}),
            ...(endTime ? { lte: new Date(endTime) } : {}),
          },
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.rawEvent.count({ where }),
    prisma.rawEvent.findMany({
      where,
      orderBy: { receivedAt: "desc" },
      skip: (pageIndex - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return Response.json({
    code: 200,
    message: "success",
    data: {
      total,
      page_index: pageIndex,
      page_size: pageSize,
      list: rows.map((e) => ({
        id: e.id,
        shop: e.shop,
        vid: e.vid,
        pixel_client_id: e.pixelClientId,
        event_id: e.eventId,
        event_name: e.eventName,
        page_url: e.pageUrl,
        referrer: e.referrer,
        user_agent: e.userAgent,
        ip: e.ip,
        country: e.country,
        occurred_at: e.occurredAt,
        received_at: e.receivedAt,
        ...(withPayload ? { payload: safeParse(e.payload) } : {}),
      })),
    },
  });
};
