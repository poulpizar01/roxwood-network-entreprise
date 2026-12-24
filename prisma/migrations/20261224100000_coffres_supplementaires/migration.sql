-- CreateTable
CREATE TABLE "MonitoringExtraSafeChannel" (
    "channelId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitoringExtraSafeChannel_pkey" PRIMARY KEY ("channelId")
);

-- CreateIndex
CREATE INDEX "MonitoringExtraSafeChannel_guildId_idx" ON "MonitoringExtraSafeChannel"("guildId");

-- AddForeignKey
ALTER TABLE "MonitoringExtraSafeChannel" ADD CONSTRAINT "MonitoringExtraSafeChannel_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "GuildConfig"("guildId") ON DELETE RESTRICT ON UPDATE CASCADE;
