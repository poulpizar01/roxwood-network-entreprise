-- CreateTable
CREATE TABLE "MonitoringCursor" (
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "lastMessageId" BIGINT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonitoringCursor_pkey" PRIMARY KEY ("guildId","channelId")
);
