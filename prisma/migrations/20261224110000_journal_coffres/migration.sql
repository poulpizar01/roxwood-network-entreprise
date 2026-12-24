-- Un coffre se reconnait par son numero (la position en secours) ou, coffre supplementaire, par son salon.
-- Les coffres et mouvements existants restent en place : le numero est ajoute au premier log recu a leur position.
-- AlterTable
ALTER TABLE "MonitoringSafe" ADD COLUMN     "numero" TEXT,
ADD COLUMN     "salonId" TEXT,
ADD COLUMN     "suite" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "positionKey" DROP NOT NULL;

-- AlterTable
ALTER TABLE "WebhookSubscription" ADD COLUMN     "coffreCurseur" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "MonitoringSafeLog" (
    "id" BIGSERIAL NOT NULL,
    "guildId" TEXT NOT NULL,
    "salonId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "embedIndex" INTEGER NOT NULL,
    "etat" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitoringSafeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MonitoringSafeLog_messageId_embedIndex_key" ON "MonitoringSafeLog"("messageId", "embedIndex");

-- CreateIndex
CREATE INDEX "MonitoringSafeLog_guildId_id_idx" ON "MonitoringSafeLog"("guildId", "id");

-- CreateIndex
CREATE INDEX "MonitoringSafeLog_salonId_id_idx" ON "MonitoringSafeLog"("salonId", "id");

-- CreateIndex
CREATE INDEX "MonitoringSafeLog_createdAt_idx" ON "MonitoringSafeLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MonitoringSafe_salonId_key" ON "MonitoringSafe"("salonId");

-- CreateIndex
CREATE UNIQUE INDEX "MonitoringSafe_guildId_numero_key" ON "MonitoringSafe"("guildId", "numero");
