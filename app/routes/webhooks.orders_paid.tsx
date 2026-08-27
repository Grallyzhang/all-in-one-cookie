import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// orders/paid 为成交权威数据源。第一阶段仅原样落库，归因后续阶段实现。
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
