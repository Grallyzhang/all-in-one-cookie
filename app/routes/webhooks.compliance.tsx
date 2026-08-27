import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// GDPR/CCPA 强制合规 webhook（customers/data_request, customers/redact, shop/redact）。
// 当前阶段仅记录落库；后续阶段需实现按 visitor/customer 查找、导出与删除数据。
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);

  await db.rawEvent.create({
    data: {
      shop,
      eventName: `webhook:${topic}`,
      payload: JSON.stringify(payload ?? {}),
    },
  });

  return new Response();
};
