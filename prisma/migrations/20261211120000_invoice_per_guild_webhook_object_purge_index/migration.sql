-- ARG-1 : numero de facture unique par guilde (et non plus sur toutes les guildes).
ALTER TABLE "ServiceOrder" ADD COLUMN "guildId" TEXT;
UPDATE "ServiceOrder" o SET "guildId" = t."guildId" FROM "Ticket" t WHERE t."id" = o."ticketId";
ALTER TABLE "ServiceOrder" ALTER COLUMN "guildId" SET NOT NULL;
DROP INDEX "ServiceOrder_invoiceNumber_key";
CREATE UNIQUE INDEX "ServiceOrder_guildId_invoiceNumber_key" ON "ServiceOrder"("guildId", "invoiceNumber");

-- WEB-8 : identifiant d'objet pour remplacer les relances en attente du meme objet.
ALTER TABLE "WebhookDeliveryAttempt" ADD COLUMN "objectId" TEXT;
CREATE INDEX "WebhookDeliveryAttempt_subscriptionId_eventType_objectId_idx" ON "WebhookDeliveryAttempt"("subscriptionId", "eventType", "objectId");

-- FIA-14b : purge quotidienne de MonitoringEvent filtree sur createdAt seul.
CREATE INDEX "MonitoringEvent_createdAt_idx" ON "MonitoringEvent"("createdAt");
