import { PermissionFlagsBits, SlashCommandBuilder, ChannelType } from "discord.js";
import type { Command } from "./types.js";
import { MAX_PANEL_ADMIN_ROLES, canAdministerPanel, getGuildConfig, setPanelChannel, updatePanelAdminRole } from "../services/guildConfigService.js";
import { refreshRootPanelMessage } from "../services/panelService.js";

/**
 * `/config` : commande d'administration (reservee `ManageGuild`). La majorite des reglages
 * (categories de tickets, roles de gestion, catalogue, recrutement...) se font via le
 * panneau par boutons (voir `panelService.ts`, `interactionCreate.ts` prefixe `panel:`) ;
 * `set-panel-channel` designe le salon qui l'accueille ; `panel-role-*` designent les roles qui,
 * en plus de « Gerer le serveur », peuvent faire les actions sensibles du panneau. Ces sous-commandes
 * restent reservees a « Gerer le serveur » (jamais a un role designe : sinon il pourrait se donner des pouvoirs).
 */
export const configCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("config")
    .setDescription("Configurer la sur-couche de tickets pour ce serveur")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName("set-panel-channel")
        .setDescription("Salon qui accueille le panneau d'administration par boutons")
        .addChannelOption((opt) =>
          opt
            .setName("channel")
            .setDescription("Salon du panneau")
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName("panel-role-add")
        .setDescription("Autoriser un rôle à administrer le panneau (en plus de « Gérer le serveur »)")
        .addRoleOption((opt) => opt.setName("role").setDescription("Rôle à autoriser").setRequired(true))
    )
    .addSubcommand((sub) =>
      sub
        .setName("panel-role-remove")
        .setDescription("Retirer à un rôle le droit d'administrer le panneau")
        .addRoleOption((opt) => opt.setName("role").setDescription("Rôle à retirer").setRequired(true))
    )
    .addSubcommand((sub) => sub.setName("panel-role-list").setDescription("Lister les rôles autorisés à administrer le panneau")) as SlashCommandBuilder,

  async execute(interaction) {
    if (!interaction.inGuild()) return;
    const sub = interaction.options.getSubcommand();
    // Revérifié ici : un admin peut ouvrir /config à un autre rôle dans Intégrations, sans lui donner « Gérer le serveur ».
    // Le salon du panneau et la liste des rôles sont ouverts aux rôles désignés ; les ajouts/retraits de rôles restent à « Gérer le serveur ».
    const openToPanelRoles = sub === "set-panel-channel" || sub === "panel-role-list";
    const allowed = openToPanelRoles
      ? await canAdministerPanel(interaction.guildId, interaction.memberPermissions, interaction.member?.roles)
      : interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild);
    if (!allowed) {
      await interaction.reply({
        content: openToPanelRoles
          ? "Cette commande est réservée aux membres avec la permission « Gérer le serveur » ou à un rôle désigné par /config panel-role-add."
          : "Cette commande est réservée aux membres avec la permission « Gérer le serveur ».",
        ephemeral: true,
      });
      return;
    }

    if (sub === "set-panel-channel") {
      const channel = interaction.options.getChannel("channel", true);
      await setPanelChannel(interaction.guildId, channel.id);
      await refreshRootPanelMessage(interaction.client, interaction.guildId, channel.id);
      await interaction.reply({ content: `Panneau d'administration installé dans <#${channel.id}>.`, ephemeral: true });
      return;
    }

    if (sub === "panel-role-list") {
      const roleIds = (await getGuildConfig(interaction.guildId))?.panelAdminRoleIds ?? [];
      const list = roleIds.length ? roleIds.map((id) => `<@&${id}>`).join(" ") : "aucun";
      await interaction.reply({
        content: `Rôles autorisés à administrer le panneau (en plus de « Gérer le serveur ») : ${list}`,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const add = sub === "panel-role-add";
    const role = interaction.options.getRole("role", true);
    if (role.id === interaction.guildId) {
      await interaction.reply({ content: "Le rôle @everyone ne peut pas être choisi : tout le serveur aurait accès au panneau.", ephemeral: true });
      return;
    }
    const result = await updatePanelAdminRole(interaction.guildId, role.id, add);
    const content =
      result === "full"
        ? `Limite atteinte : ${MAX_PANEL_ADMIN_ROLES} rôles au maximum. Retirez-en un avant d'en ajouter.`
        : result === null
          ? add ? `<@&${role.id}> peut déjà administrer le panneau.` : `<@&${role.id}> n'était pas autorisé : rien à retirer.`
          : add ? `<@&${role.id}> peut maintenant administrer le panneau.` : `<@&${role.id}> ne peut plus administrer le panneau.`;
    await interaction.reply({ content, ephemeral: true, allowedMentions: { parse: [] } });
  },
};
