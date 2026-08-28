import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { generateCredential } from "../api-auth.server";

// 后台 API 设置页：展示 Base URL，生成/删除开放 API 凭证
// secret 只在生成当次的 action 响应里出现一次，界面上此后只见掩码
export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);

  const baseUrl = new URL(request.url).origin;
  const credentials = await prisma.apiCredential.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      clientId: true,
      secretPreview: true,
      createdAt: true,
      lastUsedAt: true,
    },
  });

  return { baseUrl, credentials };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  await authenticate.admin(request);
  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "generate") {
    const cred = generateCredential();
    await prisma.apiCredential.create({
      data: {
        clientId: cred.clientId,
        secretHash: cred.secretHash,
        secretPreview: cred.secretPreview,
      },
    });
    // 明文仅此一次下发，服务端不留存
    return {
      ok: true,
      generated: { clientId: cred.clientId, clientSecret: cred.clientSecret },
    };
  }

  if (intent === "delete") {
    const id = String(formData.get("id") ?? "");
    if (id) await prisma.apiCredential.delete({ where: { id } });
    return { ok: true, generated: null };
  }

  return { ok: false, generated: null };
};

const thStyle = { textAlign: "left" as const, padding: "6px 10px" };
const tdStyle = { padding: "6px 10px", verticalAlign: "top" as const };
const mono = { fontFamily: "monospace", fontSize: "12px" };

export default function ApiSettingsPage() {
  const { baseUrl, credentials } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const busy = fetcher.state !== "idle";
  const generated = fetcher.data?.generated ?? null;

  return (
    <s-page heading="开放 API 设置">
      <s-section heading="Base URL">
        <s-paragraph>
          当前环境 Base URL：<code style={mono}>{baseUrl}</code>
        </s-paragraph>
        <s-paragraph>
          可用接口：GET /api/events ｜ GET /api/visitors ｜ GET /api/attribution
          ｜ POST /api/collect（采集端点，无需鉴权）
        </s-paragraph>
        <s-paragraph>
          调用方式：请求头携带 clientId 与 clientSecret。字段与示例见仓库
          cookie-api-docs.md。
        </s-paragraph>
      </s-section>

      <s-section heading="API 凭证">
        <s-paragraph>
          secret 只在生成时显示一次，服务端不存明文（仅 SHA-256
          哈希），之后无法查看，只能删除后重新生成。
        </s-paragraph>
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="generate" />
          <button type="submit" disabled={busy}>
            {busy ? "生成中…" : "生成新凭证"}
          </button>
        </fetcher.Form>

        {generated && (
          <s-section heading="新凭证（仅显示一次，请立即保存）">
            <s-paragraph>
              clientId：<code style={mono}>{generated.clientId}</code>
              <br />
              clientSecret：
              <code style={mono}>{generated.clientSecret}</code>
            </s-paragraph>
          </s-section>
        )}

        <table style={{ width: "100%", borderCollapse: "collapse", ...mono }}>
          <thead>
            <tr style={{ borderBottom: "1px solid #ccc" }}>
              <th style={thStyle}>clientId</th>
              <th style={thStyle}>secret</th>
              <th style={thStyle}>创建时间</th>
              <th style={thStyle}>最近使用</th>
              <th style={thStyle}>操作</th>
            </tr>
          </thead>
          <tbody>
            {credentials.map((c) => (
              <tr key={c.id} style={{ borderBottom: "1px solid #eee" }}>
                <td style={{ ...tdStyle, ...mono }}>{c.clientId}</td>
                <td style={{ ...tdStyle, ...mono }}>{c.secretPreview}</td>
                <td style={tdStyle}>{new Date(c.createdAt).toLocaleString()}</td>
                <td style={tdStyle}>
                  {c.lastUsedAt ? new Date(c.lastUsedAt).toLocaleString() : "-"}
                </td>
                <td style={tdStyle}>
                  <fetcher.Form method="post">
                    <input type="hidden" name="intent" value="delete" />
                    <input type="hidden" name="id" value={c.id} />
                    <button type="submit" disabled={busy}>
                      删除
                    </button>
                  </fetcher.Form>
                </td>
              </tr>
            ))}
            {credentials.length === 0 && (
              <tr>
                <td style={tdStyle} colSpan={5}>
                  暂无凭证，点击上方按钮生成。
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
