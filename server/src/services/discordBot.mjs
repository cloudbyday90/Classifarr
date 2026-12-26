/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import {
  GatewayIntentBits,
} from 'discord.js';
import * as db from '../config/database.mjs';
import { ServiceUnavailableError } from '../utils/appError.mjs';

import { discordConfigIntegrityService } from './discordConfigIntegrityService.mjs';
import * as systemAlertService from './systemAlertService.mjs';
import * as interactionHandler from './discordInteractionHandler.mjs';
import * as connectionManager from './discordConnectionManager.mjs';
import { createRuntimeDiscordClient as createDiscordClient } from './discordProviderRuntime.mjs';
import { discordDelivery } from './discordDelivery.mjs';
import { sendConfidenceBasedNotification as sendConfidenceNotification } from './discordConfidenceNotification.mjs';
import { sendClassificationNotification as sendClassificationNotificationFn } from './discordClassificationNotification.mjs';
import { sendPendingDecisionNotification as sendPendingDecisionNotificationFn } from './discordPendingNotification.mjs';

function warnDiscordRuntimeFailure({ category, message, metadata = {}, dedupeSignature }) {
  discordConfigIntegrityService.warnRuntimeFailure({
    category,
    message,
    metadata,
    dedupeSignature,
  });
}

class DiscordBotService {
  constructor() {
    this.client = null;
    this.channelId = null;
    this.isInitialized = false;
    this.config = null;
  }

  async loadConfig(ignoreEnabledStatus = false) {
    const enabledFilter = ignoreEnabledStatus ? "" : "AND enabled = true";
    const result = await db.query(
      `SELECT * FROM notification_config WHERE type = $1 ${enabledFilter} LIMIT 1`,
      ["discord"],
    );
    if (result.rows.length > 0) {
      this.config = result.rows[0];
      return this.config;
    }

    this.config = {
      bot_token: process.env.DISCORD_BOT_TOKEN,
      channel_id: process.env.DISCORD_CHANNEL_ID,
      enabled: false,
    };
    return this.config;
  }

  async testConnection(botToken = null, channelId = null) {
    const config = botToken ? { bot_token: botToken } : await this.loadConfig(true);
    return connectionManager.testConnection(botToken, channelId, config, connectionManager.checkChannelPermissions);
  }

  checkChannelPermissions(channel, botUserId) {
    return connectionManager.checkChannelPermissions(channel, botUserId);
  }

  async getServers(botToken = null) {
    const config = await this.loadConfig(true);
    return connectionManager.getServers(botToken, config);
  }

  async getChannels(serverId, botToken = null) {
    const config = await this.loadConfig(true);
    return connectionManager.getChannels(serverId, botToken, config);
  }

  async getMentionTargets(serverId, botToken = null) {
    const config = await this.loadConfig(true);
    return connectionManager.getMentionTargets(serverId, botToken, config);
  }

  async getChannelDetails(channelId, botToken = null) {
    const config = await this.loadConfig(true);
    return connectionManager.getChannelDetails(channelId, botToken, config);
  }

  async reinitialize() {
    if (this.client) {
      await this.client.destroy();
      this.client = null;
      this.isInitialized = false;
    }
    await this.initialize();
  }

  async initialize() {
    const config = await this.loadConfig();
    const token = config.bot_token;
    this.channelId = config.channel_id;

    if (!token || !this.channelId || !config.enabled) {
      throw new ServiceUnavailableError("Discord bot not configured or not enabled");
    }

    this.client = createDiscordClient({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
    });

    this.client.on("interactionCreate", async (interaction) => {
      await interactionHandler.handleInteraction(interaction);
    });
    // Capture this client, not a replacement installed by reinitialize().
    const deliveryClient = this.client;
    deliveryClient.on('messageCreate', message => {
      void discordDelivery.observe(message, deliveryClient, warnDiscordRuntimeFailure);
    });
    deliveryClient.on('messageUpdate', (_previous, message) => {
      // Missing/partial evidence stays unconfirmed; never fetch or resend here.
      void discordDelivery.observe(message, deliveryClient, warnDiscordRuntimeFailure);
    });

    await this.client.login(token);
    this.isInitialized = true;
  }

  async sendClassificationNotification(metadata, result) {
    if (!this.isInitialized || !this.client) {
      warnDiscordRuntimeFailure({
        category: 'notification_skipped_not_initialized',
        message: 'Discord classification notification skipped because the bot is not initialized',
        metadata: {
          isInitialized: this.isInitialized,
          hasClient: !!this.client,
        },
        dedupeSignature: `${this.isInitialized}:${!!this.client}:classification`,
      });
      return;
    }

    const config = await this.loadConfig();
    return sendClassificationNotificationFn(metadata, result, {
      client: this.client,
      channelId: this.channelId,
      config,
      warnFn: warnDiscordRuntimeFailure,
    });
  }

  async sendConfidenceBasedNotification(metadata, result) {
    if (!this.isInitialized || !this.client) {
      warnDiscordRuntimeFailure({
        category: 'notification_skipped_not_initialized',
        message: 'Discord confidence-based notification skipped because the bot is not initialized',
        metadata: {
          isInitialized: this.isInitialized,
          hasClient: !!this.client,
        },
        dedupeSignature: `${this.isInitialized}:${!!this.client}:confidence`,
      });
      return;
    }

    const config = await this.loadConfig();
    return sendConfidenceNotification(metadata, result, {
      client: this.client,
      channelId: this.channelId,
      config,
      sendClassificationNotification: this.sendClassificationNotification.bind(this),
      warnFn: warnDiscordRuntimeFailure,
    });
  }

  async sendPendingDecisionNotification(metadata, result) {
    if (!this.isInitialized || !this.client) {
      warnDiscordRuntimeFailure({
        category: 'notification_skipped_not_initialized',
        message: 'Discord pending-item notification skipped because the bot is not initialized',
        metadata: {
          isInitialized: this.isInitialized,
          hasClient: !!this.client,
        },
        dedupeSignature: `${this.isInitialized}:${!!this.client}:pending`,
      });
      return { sent: false, reason: 'not_initialized' };
    }

    const config = await this.loadConfig();
    return sendPendingDecisionNotificationFn(metadata, result, {
      client: this.client,
      channelId: this.channelId,
      config,
      warnFn: warnDiscordRuntimeFailure,
    });
  }

  async sendSystemAlert(serviceKey, newStatus, previousStatus) {
    try {
      if (!this.isInitialized || !this.client) {
        return;
      }

      const config = await this.loadConfig();
      if (!config || config.notify_on_system_errors === false) {
        return;
      }

      const isRecovery = newStatus === 'connected';
      if (systemAlertService.shouldThrottleAlert(serviceKey, isRecovery)) {
        return;
      }

      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel) {
        return;
      }

      const embed = systemAlertService.buildSystemAlertEmbed(serviceKey, newStatus, previousStatus);
      await channel.send({ embeds: [embed] });

      systemAlertService.recordAlertSent(serviceKey);
    } catch (err) {
      warnDiscordRuntimeFailure({
        category: 'system_alert_send_failed',
        message: 'Discord system alert failed to send',
        metadata: {
          error: err.message,
          serviceKey,
          newStatus,
          previousStatus: previousStatus || null,
        },
        dedupeSignature: `${serviceKey}:${newStatus}:${err.code || err.name || err.message}`,
      });
    }
  }

  /**
   * The daily count of waiting titles. It belongs to no classification, so like a system alert it has no
   * delivery receipt. `claim` takes the day before anything is sent: a send that fails, or whose result is
   * unknown, is not repeated until the next day.
   */
  async sendWaitingReminder({ text, nonce, claim }) {
    const config = await this.loadConfig();
    if (!config.enabled || config.notify_on_pending_items === false) {
      return { sent: false, reason: 'disabled' };
    }
    // Still connecting: the day stays unclaimed, so a later run sends it.
    if (!this.isInitialized || !this.client) {
      return { sent: false, reason: 'not_initialized' };
    }
    if (!await claim()) {
      return { sent: false, reason: 'already_handled' };
    }

    try {
      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel) throw new Error('channel_not_found');
      await channel.send({ content: text, allowedMentions: { parse: [] }, nonce, enforceNonce: true });
      return { sent: true };
    } catch (err) {
      warnDiscordRuntimeFailure({
        category: 'waiting_reminder_send_failed',
        message: 'Discord reminder of waiting titles failed to send; the next one follows tomorrow',
        metadata: { error: err.message },
        dedupeSignature: `waiting_reminder:${err.code || err.name || err.message}`,
      });
      return { sent: false, reason: 'send_failed' };
    }
  }
}

export const discordBotService = new DiscordBotService();
