import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useState } from "react";
import { useLoaderData, useRouteError, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  // 探测阶段不按 shop 过滤：像素事件的 shop 字段是店铺自定义域名（如 www.mooncool.com），
  // 与 session.shop（xxx.myshopify.com）不一致，过滤会误杀像素数据
  const events = await prisma.rawEvent.findMany({
    orderBy: { receivedAt: "desc" },
    take: 200,
  });

  const vidGroups = await prisma.rawEvent.groupBy({
    by: ["vid"],
    where: { vid: { not: null } },
    _count: { id: true },
    _min: { receivedAt: true },
    _max: { receivedAt: true },
  });

  const eventNameCounts = await prisma.rawEvent.groupBy({
    by: ["eventName"],
    _count: { id: true },
  });

  // 按 visitor 汇总其出现过的来源信号（utm / clickid）
  const vidChannels: Record<string, Set<string>> = {};
  for (const e of events) {
    if (!e.vid) continue;
    try {
      const p = JSON.parse(e.payload);
      const channels = vidChannels[e.vid] ?? new Set<string>();
      if (p.attribution?.utm?.utm_source)
        channels.add(`utm:${p.attribution.utm.utm_source}`);
      for (const key of Object.keys(p.attribution?.clickIds ?? {}))
        channels.add(key);
      if (channels.size > 0) vidChannels[e.vid] = channels;
    } catch {
      // 忽略解析失败
    }
  }

  return {
    shop,
    totalEvents: await prisma.rawEvent.count(),
    events: events.map((e) => ({ ...e, payload: e.payload })),
    visitors: vidGroups
      .map((g) => ({
        vid: g.vid as string,
        count: g._count.id,
        firstSeen: g._min.receivedAt,
        lastSeen: g._max.receivedAt,
        channels: Array.from(vidChannels[g.vid as string] ?? []),
      }))
      .sort(
        (a, b) =>
          new Date(b.lastSeen ?? 0).getTime() -
          new Date(a.lastSeen ?? 0).getTime(),
      ),
    eventNameCounts: eventNameCounts.map((g) => ({
      name: g.eventName,
      count: g._count.id,
    })),
  };
};

const thStyle = { textAlign: "left" as const, padding: "6px 10px" };
const tdStyle = { padding: "6px 10px", verticalAlign: "top" as const };
const mono = { fontFamily: "monospace", fontSize: "12px" };

function shortId(id: string | null) {
  if (!id) return "-";
  return id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export default function ProbePage() {
  const { shop, totalEvents, events, visitors, eventNameCounts } =
    useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const [testState, setTestState] = useState<"idle" | "sending" | "done">(
    "idle",
  );

  // 服务器自测：直接写一条 _server_test，验证 接收→入库→展示 链路
  async function sendTestEvent() {
    setTestState("sending");
    try {
      await fetch("/api/collect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          schemaVersion: 1,
          pixelVersion: "probe-button",
          eventName: "_server_test",
          eventTimestamp: new Date().toISOString(),
          shop,
          page: { url: `https://${shop}/probe-button-test` },
        }),
      });
    } finally {
      setTestState("done");
      revalidator.revalidate();
      setTimeout(() => setTestState("idle"), 3000);
    }
  }

  return (
    <s-page heading="Cookie 数据探测">
      <s-section heading={`概览（${shop}）`}>
        <s-paragraph>
          总事件数：{totalEvents} ｜ 独立 visitor：{visitors.length} ｜
          本页展示最近 {events.length} 条
        </s-paragraph>
        <s-paragraph>
          事件分布：
          {eventNameCounts.length === 0
            ? " 暂无数据"
            : eventNameCounts.map((g) => `${g.name} × ${g.count}`).join("，")}
        </s-paragraph>
        <button onClick={sendTestEvent} disabled={testState === "sending"}>
          {testState === "sending"
            ? "发送中…"
            : testState === "done"
              ? "已发送，列表已刷新"
              : "发送测试事件 (_server_test)"}
        </button>
      </s-section>

      <s-section heading="Visitor 轨迹（按 _ac_vid 聚合）">
        <table style={{ width: "100%", borderCollapse: "collapse", ...mono }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #ccc" }}>
              <th style={thStyle}>vid</th>
              <th style={thStyle}>事件数</th>
              <th style={thStyle}>首次进站</th>
              <th style={thStyle}>最近进站</th>
              <th style={thStyle}>来源信号</th>
            </tr>
          </thead>
          <tbody>
            {visitors.map((v) => (
              <tr key={v.vid} style={{ borderBottom: "1px solid #eee" }}>
                <td style={{ ...tdStyle, ...mono }} title={v.vid}>
                  {shortId(v.vid)}
                </td>
                <td style={tdStyle}>{v.count}</td>
                <td style={tdStyle}>
                  {v.firstSeen ? new Date(v.firstSeen).toLocaleString() : "-"}
                </td>
                <td style={tdStyle}>
                  {v.lastSeen ? new Date(v.lastSeen).toLocaleString() : "-"}
                </td>
                <td style={tdStyle}>
                  {v.channels.length ? v.channels.join(", ") : "-"}
                </td>
              </tr>
            ))}
            {visitors.length === 0 && (
              <tr>
                <td style={tdStyle} colSpan={5}>
                  暂无 visitor 数据
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </s-section>

      <s-section heading="原始事件（点击行展开完整 payload，逐字段核对可得性）">
        <table style={{ width: "100%", borderCollapse: "collapse", ...mono }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #ccc" }}>
              <th style={thStyle}>接收时间</th>
              <th style={thStyle}>事件</th>
              <th style={thStyle}>shop</th>
              <th style={thStyle}>vid</th>
              <th style={thStyle}>页面</th>
              <th style={thStyle}>详情</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id} style={{ borderBottom: "1px solid #eee" }}>
                <td style={tdStyle}>
                  {new Date(e.receivedAt).toLocaleString()}
                </td>
                <td style={tdStyle}>{e.eventName}</td>
                <td style={tdStyle}>{e.shop ?? "-"}</td>
                <td style={{ ...tdStyle, ...mono }} title={e.vid ?? ""}>
                  {shortId(e.vid)}
                </td>
                <td
                  style={{
                    ...tdStyle,
                    maxWidth: "280px",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                  title={e.pageUrl ?? ""}
                >
                  {e.pageUrl ?? "-"}
                </td>
                <td style={tdStyle}>
                  <details>
                    <summary style={{ cursor: "pointer" }}>payload</summary>
                    <pre
                      style={{
                        ...mono,
                        maxWidth: "720px",
                        maxHeight: "400px",
                        overflow: "auto",
                        background: "#f6f6f7",
                        padding: "8px",
                      }}
                    >
                      {JSON.stringify(JSON.parse(e.payload), null, 2)}
                    </pre>
                  </details>
                </td>
              </tr>
            ))}
            {events.length === 0 && (
              <tr>
                <td style={tdStyle} colSpan={6}>
                  暂无事件。请先在店铺前台触发浏览/加购/结账动作。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </s-section>
    </s-page>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
