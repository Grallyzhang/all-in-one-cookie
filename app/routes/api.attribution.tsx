import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticateApi } from "../api-auth.server";

type TouchPoint = {
  utm?: Record<string, string>;
  clickIds?: Record<string, string>;
  landingUrl?: string;
  at?: string;
} | null;

// GET /api/attribution：按 vid 汇总的归因视图（first/last touch + 转化情况）
// 说明：像素 checkout_completed 事件内 data.checkout 携带订单信息，作为转化判定来源
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const authError = await authenticateApi(request);
  if (authError) return authError;

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop") || undefined;
  const startTime = url.searchParams.get("start_time");
  const endTime = url.searchParams.get("end_time");
  const pageIndex = Math.max(
    1,
    Number(url.searchParams.get("page_index")) || 1,
  );
  const pageSize = Math.min(
    200,
    Math.max(1, Number(url.searchParams.get("page_size")) || 50),
  );

  const where = {
    vid: { not: null },
    ...(shop ? { shop } : {}),
    ...(startTime || endTime
      ? {
          receivedAt: {
            ...(startTime ? { gte: new Date(startTime) } : {}),
            ...(endTime ? { lte: new Date(endTime) } : {}),
          },
        }
      : {}),
  };

  // 扫时间范围内最近事件在内存中聚合（上限 5000 条，超出请缩小时间范围）
  const rows = await prisma.rawEvent.findMany({
    where,
    orderBy: { receivedAt: "desc" },
    take: 5000,
    select: { vid: true, eventName: true, payload: true, receivedAt: true },
  });

  type VidAgg = {
    vid: string;
    event_count: number;
    last_seen: Date;
    first_touch: TouchPoint;
    last_touch: TouchPoint;
    converted: boolean;
    orders: { order_id: string | null; checkout_token: string | null; at: Date }[];
  };
  const byVid = new Map<string, VidAgg>();

  for (const e of rows) {
    if (!e.vid) continue;
    let agg = byVid.get(e.vid);
    if (!agg) {
      agg = {
        vid: e.vid,
        event_count: 0,
        last_seen: e.receivedAt,
        first_touch: null,
        last_touch: null,
        converted: false,
        orders: [],
      };
      byVid.set(e.vid, agg);
    }
    agg.event_count += 1;
    if (e.receivedAt > agg.last_seen) agg.last_seen = e.receivedAt;

    try {
      const p = JSON.parse(e.payload);
      // first/last touch 由 pixel 持久化在每个事件的 attribution 字段里，取最新一条即可
      if (!agg.first_touch && p.attribution?.first)
        agg.first_touch = p.attribution.first;
      if (!agg.last_touch && p.attribution?.last)
        agg.last_touch = p.attribution.last;

      if (e.eventName === "checkout_completed") {
        agg.converted = true;
        const checkout = p.data?.checkout ?? {};
        agg.orders.push({
          order_id: checkout?.order?.id ? String(checkout.order.id) : null,
          checkout_token: checkout?.token ?? null,
          at: e.receivedAt,
        });
      }
    } catch {
      // 忽略解析失败的行
    }
  }

  const all = Array.from(byVid.values()).sort(
    (a, b) => b.last_seen.getTime() - a.last_seen.getTime(),
  );
  const page = all.slice((pageIndex - 1) * pageSize, pageIndex * pageSize);

  return Response.json({
    code: 200,
    message: "success",
    data: {
      total: all.length,
      page_index: pageIndex,
      page_size: pageSize,
      scanned_events: rows.length,
      list: page,
    },
  });
};
