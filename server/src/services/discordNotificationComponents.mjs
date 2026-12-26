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
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from 'discord.js';
import {
  CLASSIFICATION_CORRECTION_PLACEHOLDER, createDiscordLibraryMenus, discordLibraryLabel, distinctLibraries,
} from './discordLibrarySelectionControl.mjs';

const BUTTONS_PER_ROW = 5;
// The settings page offers up to 4. More than two full rows of buttons would leave too little room for the menus.
const MAXIMUM_ALTERNATIVE_BUTTONS = 9;

export function createTieredComponents(
  classificationId,
  libraries,
  tier,
  requireAllConfirmations = false,
) {
  const components = [];
  const effectiveTier =
    tier.tier === 'auto' && requireAllConfirmations ? 'verify' : tier.tier;

  if (effectiveTier === 'auto') {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`verify_yes_${classificationId}`)
          .setLabel('\u2713 Looks right')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`verify_no_${classificationId}`)
          .setLabel('\u2717 Wrong library')
          .setStyle(ButtonStyle.Danger),
      ),
    );
  } else if (effectiveTier === 'verify') {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`verify_yes_${classificationId}`)
          .setLabel('\u2713 Yes, Correct')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`verify_no_${classificationId}`)
          .setLabel('\u2717 No, Choose Different')
          .setStyle(ButtonStyle.Danger),
      ),
    );
  } else if (effectiveTier === 'clarify' || effectiveTier === 'manual') {
    if (libraries.length > 1) {
      components.push(...createDiscordLibraryMenus(classificationId, libraries,
        { placeholder: 'Or manually select a library...' }).rows);
    }
  }

  return components;
}

export function createCorrectionComponents(
  classificationId,
  libraries,
  buttonCount = 3,
  includeDropdown = true,
) {
  const components = [];

  const alternativeLibraries = distinctLibraries(libraries).slice(1, Math.min(buttonCount, MAXIMUM_ALTERNATIVE_BUTTONS) + 1);

  if (alternativeLibraries.length > 0) {
    const buttons = [
      new ButtonBuilder()
        .setCustomId(`correct_${classificationId}`)
        .setLabel('\u2713 Correct')
        .setStyle(ButtonStyle.Success),
    ];

    alternativeLibraries.forEach((lib) => {
      buttons.push(
        new ButtonBuilder()
          .setCustomId(`reclassify_${classificationId}_${lib.id}`)
          .setLabel(`\u2192 ${discordLibraryLabel(lib, 78)}`)
          .setStyle(ButtonStyle.Secondary),
      );
    });

    for (let start = 0; start < buttons.length; start += BUTTONS_PER_ROW) {
      components.push(new ActionRowBuilder().addComponents(buttons.slice(start, start + BUTTONS_PER_ROW)));
    }
  }

  if (includeDropdown && libraries.length > 1) {
    components.push(...createDiscordLibraryMenus(classificationId, libraries,
      { placeholder: CLASSIFICATION_CORRECTION_PLACEHOLDER, usedRows: components.length }).rows);
  }

  return components;
}
