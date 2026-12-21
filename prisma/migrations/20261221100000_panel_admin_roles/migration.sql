-- Roles autorises (en plus de « Gerer le serveur ») aux actions sensibles du panneau, geres par /config panel-role.
ALTER TABLE "GuildConfig" ADD COLUMN "panelAdminRoleIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
