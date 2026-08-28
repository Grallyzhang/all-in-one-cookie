import type { LoaderFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticateApi } from "../api-auth.server";

// GET /api/visitors：按 vid 聚合的访客轨迹（事件数、首末次进站、来源信号、最近 IP/地域）
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const authError = await authenticateApi(request);
  if (authError) return authError;

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop") || undefined;
  const pageIndex = Math.max(
    1,
    Number(url.searchParams.get("page_index")) || 1,
  );
  const pageSize = Math.min(
    200,
    Math.max(1, Number(url.searchParams.get("page_size")) || 50),
  );

  const where = { vid: { not: null }, ...(shop ? { shop } : {}) };

  // 全量 groupBy 后在内存中排序分页（sqlite 下 groupBy 不支持 orderBy 聚合字段）
  const groups = await prisma.rawEvent.groupBy({
    by: ["vid"],
    where,
    _count: { id: true },
    _min: { receivedAt: true },
    _max: { receivedAt: true },
  });
  groups.sort(
    (a, b) =>
      new Date(b._max.receivedAt ?? 0).getTime() -
      new Date(a._max.receivedAt ?? 0).getTime(),
  );

  const total = groups.length;
  const page = groups.slice((pageIndex - 1) * pageSize, pageIndex * pageSize);
  const vids = page.map((g) => g.vid as string);

  // 扫本页 vid 的最近事件，解析来源信号（utm/clickIds）与最近 IP/地域
  const channels: Record<string, Set<string>> = {};
  const latestGeo: Record<string, { ip: string | null; country: string | null }> =
    {};
  if (vids.length > 0) {
    const recent = await prisma.rawEvent.findMany({
      where: { ...where, vid: { in: vids } },
      orderBy: { receivedAt: "desc" },
      take: 2000,
      select: { vid: true, payload: true, ip: true, country: true },
    });
    for (const e of recent) {
      if (!e.vid) continue;
      if (!latestGeo[e.vid]) latestGeo[e.vid] = { ip: e.ip, country: e.country };
      try {
        const p = JSON.parse(e.payload);
        const set = channels[e.vid] ?? new Set<string>();
        if (p.attribution?.utm?.utm_source)
          set.add(`utm:${p.attribution.utm.utm_source}`);
        for (const key of Object.keys(p.attribution?.clickIds ?? {}))
          set.add(key);
        if (set.size > 0) channels[e.vid] = set;
      } catch {
        // 忽略解析失败的行
      }
    }
  }

  return Response.json({
    code: 200,
    message: "success",
    data: {
      total,
      page_index: pageIndex,
      page_size: pageSize,
      list: page.map((g) => {
        const vid = g.vid as string;
        return {
          vid,
          event_count: g._count.id,
          first_seen: g._min.receivedAt,
          last_seen: g._max.receivedAt,
          last_ip: latestGeo[vid]?.ip ?? null,
          last_country: latestGeo[vid]?.country ?? null,
          channels: Array.from(channels[vid] ?? []),
        };
      }),
    },
  });
};
