-- CreateTable
CREATE TABLE "RawEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT,
    "vid" TEXT,
    "pixelClientId" TEXT,
    "eventId" TEXT,
    "eventName" TEXT NOT NULL,
    "pageUrl" TEXT,
    "referrer" TEXT,
    "userAgent" TEXT,
    "payload" TEXT NOT NULL,
    "occurredAt" DATETIME,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "RawEvent_shop_receivedAt_idx" ON "RawEvent"("shop", "receivedAt");

-- CreateIndex
CREATE INDEX "RawEvent_vid_receivedAt_idx" ON "RawEvent"("vid", "receivedAt");
