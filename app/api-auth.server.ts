import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import prisma from "./db.server";

// 开放 API 鉴权：clientId 查库，secret 只做 SHA-256 哈希比对，明文永不落库
// 凭证在后台 /app/api 生成，生成时仅展示一次，之后只能重新生成

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

// 生成一对新凭证（secret 明文只在此函数返回值里出现一次，由界面展示后丢弃）
export function generateCredential() {
  const clientId = `ac_${randomBytes(8).toString("hex")}`;
  const clientSecret = `acs_${randomBytes(24).toString("hex")}`;
  return {
    clientId,
    clientSecret,
    secretHash: hashSecret(clientSecret),
    secretPreview: `${clientSecret.slice(0, 7)}********${clientSecret.slice(-4)}`,
  };
}

const UNAUTHORIZED = () =>
  Response.json(
    { code: 401, message: "invalid clientId or clientSecret" },
    { status: 401 },
  );

export async function authenticateApi(
  request: Request,
): Promise<Response | null> {
  const clientId = request.headers.get("clientId");
  const clientSecret = request.headers.get("clientSecret");
  if (!clientId || !clientSecret) return UNAUTHORIZED();

  const cred = await prisma.apiCredential.findUnique({ where: { clientId } });
  if (!cred) return UNAUTHORIZED();

  const incoming = Buffer.from(hashSecret(clientSecret), "utf8");
  const stored = Buffer.from(cred.secretHash, "utf8");
  // 等长 hex，恒定时间比对防时序侧信道
  if (incoming.length !== stored.length || !timingSafeEqual(incoming, stored)) {
    return UNAUTHORIZED();
  }

  // 记录最近使用时间（不阻塞响应）
  prisma.apiCredential
    .update({ where: { id: cred.id }, data: { lastUsedAt: new Date() } })
    .catch(() => {});

  return null;
}
