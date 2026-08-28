import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Fragment, useState } from "react";
import {
  useFetcher,
  useLoaderData,
  useRouteError,
  useRevalidator,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";

const DEFAULT_PIXEL_ENDPOINT = "https://allinonecookie.zeabur.app/api/collect";

// 查询当前店铺的 WebPixel 记录（app pixel 是否已"连接"到本店）
async function queryPixelStatus(admin: { graphql: Function }) {
  try {
    const resp = await admin.graphql(`#graphql
      query {
        webPixel {
          id
          settings
        }
      }
    `);
    const json = await resp.json();
    const wp = json?.data?.webPixel;
    return wp
      ? {
          status: "connected" as const,
          id: wp.id as string,
          endpoint: (wp.settings as { endpoint?: string })?.endpoint ?? null,
        }
      : { status: "disconnected" as const, id: null, endpoint: null };
  } catch (e) {
    return { status: `error: ${String(e)}` as const, id: null, endpoint: null };
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  const pixel = await queryPixelStatus(admin);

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
    pixel,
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

// 一键激活：在当前店铺创建 WebPixel 记录（Disconnected → Connected）
// 或更新已连接记录的 endpoint 为当前访问域名（dev 切 tunnel / 生产切正式域名）
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  // 以当前访问域名推导收集端点：dev tunnel 打开即 tunnel 地址，生产打开即正式地址
  // 强制 https：Web Pixel 沙箱拒绝 http 端点（InsecureUrlError），即使页面是 http 打开也升级为 https
  const pageUrl = new URL(request.url);
  pageUrl.protocol = "https:";
  const endpoint = `${pageUrl.origin}/api/collect`;

  if (intent === "setEndpoint") {
    const id = String(formData.get("id") ?? "");
    const resp = await admin.graphql(
      `#graphql
        mutation WebPixelUpdate($id: ID!, $settings: JSON!) {
          webPixelUpdate(id: $id, webPixel: { settings: $settings }) {
            userErrors {
              field
              message
            }
            webPixel {
              id
              settings
            }
          }
        }`,
      { variables: { id, settings: { endpoint } } },
    );
    const json = await resp.json();
    const result = json?.data?.webPixelUpdate;
    return {
      ok: Boolean(result?.webPixel),
      userErrors: result?.userErrors ?? [],
      webPixel: result?.webPixel ?? null,
      endpoint,
    };
  }

  const resp = await admin.graphql(
    `#graphql
      mutation WebPixelCreate($settings: JSON!) {
        webPixelCreate(webPixel: { settings: $settings }) {
          userErrors {
            field
            message
          }
          webPixel {
            id
            settings
          }
        }
      }`,
    {
      variables: {
        // settings 字段名需与 shopify.extension.toml 中 fields.endpoint 一致
        settings: { endpoint },
      },
    },
  );
  const json = await resp.json();
  const result = json?.data?.webPixelCreate;
  return {
    ok: Boolean(result?.webPixel),
    userErrors: result?.userErrors ?? [],
    webPixel: result?.webPixel ?? null,
    raw: json,
  };
};

function shortId(id: string | null) {
  if (!id) return "-";
  return id.length > 13 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

export default function ProbePage() {
  const { shop, pixel, totalEvents, events, visitors, eventNameCounts } =
    useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const activateFetcher = useFetcher<typeof action>();
  const [testState, setTestState] = useState<"idle" | "sending" | "done">(
    "idle",
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const refreshing = revalidator.state !== "idle";

  const activateResult = activateFetcher.data;
  const activating = activateFetcher.state !== "idle";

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
        </button>{" "}
        <button onClick={() => revalidator.revalidate()} disabled={refreshing}>
          {refreshing ? "刷新中…" : "刷新数据"}
        </button>
      </s-section>

      <s-section heading="Pixel 连接状态">
        <s-paragraph>
          当前店铺 WebPixel 记录：
          {pixel.status === "connected"
            ? `已连接 (${pixel.id})`
            : pixel.status === "disconnected"
              ? "未连接（Disconnected）——这是前台没有数据的原因"
              : pixel.status}
        </s-paragraph>
        {pixel.status === "connected" && (
          <s-paragraph>
            当前收集端点：{pixel.endpoint ?? "（未设置，pixel 代码内置默认）"}
            <br />
            本页域名推导端点：
            {`${typeof window !== "undefined" ? window.location.origin : ""}/api/collect`}
            <br />
            内置默认端点：{DEFAULT_PIXEL_ENDPOINT}
          </s-paragraph>
        )}
        {pixel.status === "connected" && (
          <activateFetcher.Form method="post">
            <input type="hidden" name="intent" value="setEndpoint" />
            <input type="hidden" name="id" value={pixel.id ?? ""} />
            <button type="submit" disabled={activating}>
              {activating
                ? "切换中…"
                : "将收集端点切换为本页域名（dev/生产一键切换）"}
            </button>
          </activateFetcher.Form>
        )}
        {pixel.status !== "connected" && (
          <activateFetcher.Form method="post">
            <button type="submit" disabled={activating}>
              {activating ? "激活中…" : "激活 Pixel（webPixelCreate）"}
            </button>
          </activateFetcher.Form>
        )}
        {activateResult && (
          <s-paragraph>
            {activateResult.ok
              ? `激活成功：${activateResult.webPixel?.id}`
              : `激活失败：${JSON.stringify(activateResult.userErrors)}`}
          </s-paragraph>
        )}
        {activateResult?.ok && (
          <s-paragraph>
            刷新本页确认状态变为「已连接」，然后去前台浏览触发心跳。
          </s-paragraph>
        )}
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
              <th style={thStyle}>IP / 地域</th>
              <th style={thStyle}>页面</th>
              <th style={thStyle}>详情</th>
            </tr>
          </thead>
          <tbody>
            {events.map((e) => (
              <Fragment key={e.id}>
                <tr style={{ borderBottom: "1px solid #eee" }}>
                  <td style={tdStyle}>
                    {new Date(e.receivedAt).toLocaleString()}
                  </td>
                  <td style={tdStyle}>{e.eventName}</td>
                  <td style={tdStyle}>{e.shop ?? "-"}</td>
                  <td style={{ ...tdStyle, ...mono }} title={e.vid ?? ""}>
                    {shortId(e.vid)}
                  </td>
                  <td style={tdStyle}>
                    {e.ip ?? "-"}
                    {e.country ? ` (${e.country})` : ""}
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
                    <button
                      style={{ cursor: "pointer" }}
                      onClick={() =>
                        setExpandedId(expandedId === e.id ? null : e.id)
                      }
                    >
                      {expandedId === e.id ? "收起" : "payload"}
                    </button>
                  </td>
                </tr>
                {expandedId === e.id && (
                  <tr style={{ borderBottom: "1px solid #eee" }}>
                    <td colSpan={7} style={{ padding: "0 10px 10px" }}>
                      <pre
                        style={{
                          ...mono,
                          width: "100%",
                          boxSizing: "border-box",
                          maxHeight: "480px",
                          overflow: "auto",
                          background: "#f6f6f7",
                          padding: "8px",
                          margin: 0,
                        }}
                      >
                        {JSON.stringify(JSON.parse(e.payload), null, 2)}
                      </pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {events.length === 0 && (
              <tr>
                <td style={tdStyle} colSpan={7}>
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
