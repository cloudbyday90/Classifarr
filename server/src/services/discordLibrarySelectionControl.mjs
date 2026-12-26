/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { ActionRowBuilder, ComponentType, StringSelectMenuBuilder } from 'discord.js';

export const CLASSIFICATION_CORRECTION_PLACEHOLDER = 'Or choose a different library...';
export const VERIFICATION_CORRECTION_PLACEHOLDER = 'Select the correct library...';

// Discord's limits: one menu takes a whole row, and one wrong value refuses the whole message.
const ROWS_PER_MESSAGE = 5;
const OPTIONS_PER_MENU = 25;
const OPTION_LABEL_LENGTH = 100;
const RANGE_NAME_LENGTH = 30;

/** Every menu of a message needs its own ID. The first keeps the ID that single menus have in messages already sent. */
const menuId = index => (index === 0 ? 'library_select' : `library_select_${index + 1}`);
export const isDiscordLibraryMenu = customId => /^library_select(?:_[2-5])?$/.test(customId);

/** A name that Discord accepts as a label: never empty, never too long, never cut inside a character. */
export function discordLibraryLabel({ id, name }, maximum = OPTION_LABEL_LENGTH) {
  const text = typeof name === 'string' ? name.trim() : '';
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(text)) return `Library ${id}`;
  if (text.length <= maximum) return text;
  return `${text.slice(0, maximum - 1).replace(/[\uD800-\uDBFF]$/, '')}\u2026`;
}

/** Each library once, in the given order. Discord refuses a repeated value or button. */
export const distinctLibraries = libraries =>
  [...new Map((libraries ?? []).map(library => [String(library.id), library])).values()];

/**
 * Menus with all libraries, or with as many as fit into the rows that `usedRows` leaves. With several menus the
 * libraries are sorted by name, and each menu says which names it holds. `omitted` counts the libraries left out.
 */
export function createDiscordLibraryMenus(classificationId, libraries, { placeholder, usedRows = 0 }) {
  const all = distinctLibraries(libraries);
  const shown = all.slice(0, Math.max(0, ROWS_PER_MESSAGE - usedRows) * OPTIONS_PER_MENU)
    .map(library => ({ ...library, label: discordLibraryLabel(library) }));
  const omitted = all.length - shown.length;
  const several = shown.length > OPTIONS_PER_MENU;
  if (several) {
    const { compare } = new Intl.Collator('en', { numeric: true });
    shown.sort((a, b) => compare(a.label, b.label));
  }
  const labels = new Map();
  for (const { label } of shown) labels.set(label, (labels.get(label) ?? 0) + 1);

  const rows = [];
  for (let start = 0; start < shown.length; start += OPTIONS_PER_MENU) {
    const part = shown.slice(start, start + OPTIONS_PER_MENU);
    const [first, last] = [part[0], part.at(-1)].map(library => discordLibraryLabel(library, RANGE_NAME_LENGTH));
    const rest = omitted > 0 && start + OPTIONS_PER_MENU >= shown.length ? ', more in Classifarr' : '';
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(menuId(rows.length))
      // The text at the end says which control this is. A library name comes before it and cannot change that.
      .setPlaceholder(several ? `${first} \u2013 ${last}${rest} \u00B7 ${placeholder}` : placeholder)
      .addOptions(part.map(({ id, label, media_type }) => ({
        label, value: `${classificationId}_${id}`,
        description: `${media_type} library${labels.get(label) > 1 ? `, ID ${id}` : ''}`,
      })))));
  }
  return { rows, omitted };
}

export function getOfferedDiscordCorrectionKind(interaction) {
  const menu = interaction.message?.components?.flatMap(row => row.components ?? []).find(component =>
    component.type === ComponentType.StringSelect && component.customId === interaction.customId &&
    !component.disabled && component.options?.some(option => option.value === interaction.values[0]),
  );
  const isFor = placeholder => menu?.placeholder === placeholder || menu?.placeholder?.endsWith(` \u00B7 ${placeholder}`);

  // Discord identifies the selected menu by custom ID. Its placeholder distinguishes
  // the two existing correction controls from the old manual-selection control.
  if (isFor(CLASSIFICATION_CORRECTION_PLACEHOLDER)) return 'classification';
  if (isFor(VERIFICATION_CORRECTION_PLACEHOLDER)) return 'confidence';
  return null;
}
