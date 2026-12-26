/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { ActionRow, ComponentType, EmbedBuilder } from 'discord.js';

const query = jest.fn(), processCorrection = jest.fn();
const withTransaction = run => run({ query });
jest.unstable_mockModule('../config/database.mjs', () => ({ query, withTransaction, default: { query, withTransaction } }));
jest.unstable_mockModule('../services/discordCorrectionHandler.mjs', () => ({ processCorrection }));
jest.unstable_mockModule('../services/discordVerificationHandler.mjs', () => ({ processVerification: jest.fn() }));
jest.unstable_mockModule('../services/discordPolicyQuestionAnswerHandler.mjs', () => ({ processPolicyQuestionAnswer: jest.fn() }));
const { handleInteraction } = await import('../services/discordInteractionHandler.mjs');
const { createCorrectionComponents, createTieredComponents } = await import('../services/discordNotificationComponents.mjs');
const { getOfferedDiscordCorrectionKind, isDiscordLibraryMenu } = await import('../services/discordLibrarySelectionControl.mjs');

const id = '9223372036854775807', messageId = '111111111111111111';
const libraries = (count, name = index => `Generated ${index}`) => Array.from({ length: count },
  (_, index) => ({ id: index + 1, name: name(index + 1), media_type: 'movie' }));
const rowsOf = components => components.map(row => row.toJSON());
const menusOf = rows => rows.flatMap(row => row.components).filter(part => part.type === ComponentType.StringSelect);
const valuesOf = rows => menusOf(rows).flatMap(menu => menu.options.map(option => option.value));

/** Discord refuses a whole message for one of these. */
function expectDiscordAccepts(rows) {
  expect(rows.length).toBeLessThanOrEqual(5);
  const parts = rows.flatMap(row => row.components);
  expect(new Set(parts.map(part => part.custom_id)).size).toBe(parts.length);
  for (const row of rows) {
    const menus = menusOf([row]);
    expect(row.components.length).toBeLessThanOrEqual(menus.length ? 1 : 5);
    for (const button of row.components.filter(part => part.type === ComponentType.Button)) {
      expect(button.label.trim().length).toBeGreaterThan(0);
      expect(button.label.length).toBeLessThanOrEqual(80);
    }
    for (const menu of menus) {
      expect(menu.placeholder.length).toBeLessThanOrEqual(150);
      expect(menu.options.length).toBeGreaterThan(0);
      expect(menu.options.length).toBeLessThanOrEqual(25);
      expect(new Set(menu.options.map(option => option.value)).size).toBe(menu.options.length);
      for (const { label, value, description } of menu.options) {
        expect(label.trim().length).toBeGreaterThan(0);
        expect(label.length).toBeLessThanOrEqual(100);
        expect(label.isWellFormed()).toBe(true);
        expect(Math.max(value.length, description.length)).toBeLessThanOrEqual(100);
      }
    }
  }
}
const interactionOn = (rows, extra) => ({ isButton: () => false, isStringSelectMenu: () => false, user: { username: 'channel-member' },
  message: { id: messageId, embeds: [new EmbedBuilder().setTitle('Generated')], components: rows.map(row => new ActionRow(row)) },
  deferUpdate: jest.fn(), editReply: jest.fn(), followUp: jest.fn(), reply: jest.fn(), ...extra });
const choose = (rows, customId, value) => interactionOn(rows, { isStringSelectMenu: () => true, customId, values: [value] });

/** Presses "Wrong library" for a title in library 1 of an installation with `all` libraries. */
async function pressWrongLibrary(all) {
  query.mockImplementation(async (sql, params) => {
    if (sql.includes('classification_history')) {
      return { rows: [{ id, status: 'routed', discord_message_id: messageId, media_type: 'movie', library_id: 1 }] };
    }
    if (sql.includes('discord_notification_deliveries')) return { rows: [{}], rowCount: 1 };
    expect(sql).toContain('IS DISTINCT FROM $2');
    return { rows: all.filter(library => library.id !== params[1]) };
  });
  const customId = `verify_no_${id}`;
  const click = interactionOn(rowsOf(createTieredComponents(id, [], { tier: 'auto' })), { isButton: () => true, customId });
  await handleInteraction(click);
  return { click, rows: click.editReply.mock.calls[0] ? rowsOf(click.editReply.mock.calls[0][0].components) : null };
}

beforeEach(() => jest.resetAllMocks());

describe('"Wrong library"', () => {
  test.each([[2, 1], [26, 1], [27, 2], [51, 2], [52, 3], [101, 4], [126, 5]])(
    'with %i libraries offers every other library in %i menus', async (count, menus) => {
      const { click, rows } = await pressWrongLibrary(libraries(count));
      expectDiscordAccepts(rows);
      expect(menusOf(rows)).toHaveLength(menus);
      expect(valuesOf(rows).toSorted()).toEqual(libraries(count).slice(1).map(library => `${id}_${library.id}`).toSorted());
      expect(click.followUp).not.toHaveBeenCalled();
    });

  test('shows what fits and names the place for the rest', async () => {
    const { click, rows } = await pressWrongLibrary(libraries(200));
    expectDiscordAccepts(rows);
    expect(valuesOf(rows)).toHaveLength(125);
    expect(click.followUp).toHaveBeenCalledWith({ ephemeral: true,
      content: 'Libraries that do not fit in this message: 74. Open Classifarr to choose one of them.' });
    expect(menusOf(rows).at(-1).placeholder).toContain('more in Classifarr');
  });

  test('says so when there is no other library', async () => {
    const { click, rows } = await pressWrongLibrary(libraries(1));
    expect(rows).toBeNull();
    expect(click.followUp).toHaveBeenCalledWith({ content: 'There is no other active library for this title.', ephemeral: true });
  });

  test('a choice from any menu starts the correction, and a value from another menu does not', async () => {
    const { rows } = await pressWrongLibrary(libraries(80));
    const menus = menusOf(rows);
    expect(menus.map(menu => menu.custom_id)).toEqual(['library_select', 'library_select_2', 'library_select_3', 'library_select_4']);
    for (const menu of menus) {
      const { value } = menu.options.at(-1);
      await handleInteraction(choose(rows, menu.custom_id, value));
      expect(processCorrection).toHaveBeenLastCalledWith(id, Number(value.split('_')[1]), expect.anything(),
        expect.objectContaining({ discordMessageId: messageId, notificationKind: 'confidence' }));
    }
    processCorrection.mockClear();
    for (const [customId, value] of [['library_select_2', menus[0].options[0].value], ['library_select_5', menus[0].options[0].value],
      ['library_select', `${id}_1`], ['library_select', `${id}_999`]]) {
      const refused = choose(rows, customId, value);
      await handleInteraction(refused);
      expect(refused.reply).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Open Classifarr') }));
    }
    expect(processCorrection).not.toHaveBeenCalled();
  });

  test('sorts several menus by name and says which names each one holds', async () => {
    const { rows } = await pressWrongLibrary(libraries(52));
    const placeholders = menusOf(rows).map(menu => menu.placeholder);
    expect(placeholders[0]).toBe('Generated 2 \u2013 Generated 26 \u00B7 Select the correct library...');
    expect(placeholders[2]).toBe('Generated 52 \u2013 Generated 52 \u00B7 Select the correct library...');
  });
});

describe('names that Discord would refuse', () => {
  const names = ['x'.repeat(150), `${'x'.repeat(98)}\u{1F3AC}\u{1F3AC}`, `${'\u{1F3AC}'.repeat(80)}`, '', '   ', '\u200B', null, undefined, 42,
    'Same', 'Same', ' Same ', `${'y'.repeat(120)}1`, `${'y'.repeat(120)}2`, 'Select the correct library...', '\u00B7 Or choose a different library...'];

  test.each([names.length, 60, 130])('never make a message with %i libraries fail', async count => {
    const all = libraries(count, index => names[index % names.length]);
    const all2 = [...all, all[3], all[3]];
    for (const components of [createCorrectionComponents(id, all2), createCorrectionComponents(id, all2, 5), createCorrectionComponents(id, all2, 500),
      createTieredComponents(id, all2, { tier: 'manual' }), createTieredComponents(id, all2, { tier: 'clarify' })]) {
      expectDiscordAccepts(rowsOf(components));
    }
    const { rows } = await pressWrongLibrary(all);
    expectDiscordAccepts(rows);
  });

  test('stay distinguishable', async () => {
    const { rows } = await pressWrongLibrary(libraries(5, index => ['', 'Kept', 'Same', 'Same', ''][index - 1]));
    expect(menusOf(rows)[0].options.map(({ label, description }) => [label, description])).toEqual([
      ['Kept', 'movie library'], ['Same', 'movie library, ID 3'], ['Same', 'movie library, ID 4'], ['Library 5', 'movie library']]);
  });

  test('cannot turn one control into another', () => {
    const all = libraries(60, () => 'Select the correct library...');
    const offered = rows => getOfferedDiscordCorrectionKind(choose(rows, 'library_select', menusOf(rows)[0].options[0].value));
    expect(offered(rowsOf(createCorrectionComponents(id, all)))).toBe('classification');
    expect(offered(rowsOf(createTieredComponents(id, all, { tier: 'manual' })))).toBeNull();
  });
});

describe('messages about a classified title', () => {
  test.each([[1, 1, 4, 100], [4, 1, 4, 100], [5, 2, 3, 75], [500, 2, 3, 75]])(
    '%i quick buttons use %i rows and leave %i menus', (buttons, buttonRows, menus, offered) => {
      const rows = rowsOf(createCorrectionComponents(id, libraries(300), buttons));
      expectDiscordAccepts(rows);
      expect(rows.length - menusOf(rows).length).toBe(buttonRows);
      expect(menusOf(rows)).toHaveLength(menus);
      expect(valuesOf(rows)).toHaveLength(offered);
      // The libraries arrive in the operator's order, so the first ones are kept.
      expect(valuesOf(rows)).toContain(`${id}_${offered}`);
      expect(menusOf(rows).at(-1).placeholder).toMatch(/, more in Classifarr \u00B7 Or choose a different library\.\.\.$/);
    });

  test('up to 25 libraries look exactly as before, so messages already sent keep working', () => {
    const rows = rowsOf(createCorrectionComponents(id, libraries(25)));
    expect(menusOf(rows)).toEqual([expect.objectContaining({ custom_id: 'library_select', placeholder: 'Or choose a different library...' })]);
    expect(menusOf(rows)[0].options[0]).toEqual({ label: 'Generated 1', value: `${id}_1`, description: 'movie library' });
    expect(getOfferedDiscordCorrectionKind(choose(rows, 'library_select', `${id}_25`))).toBe('classification');
  });

  test.each([['library_select', true], ['library_select_2', true], ['library_select_5', true], ['library_select_1', false],
    ['library_select_6', false], ['library_select_22', false], ['library_select_2\n', false], ['library_selected', false]])(
    'menu ID %j is ours: %s', (customId, ours) => { expect(isDiscordLibraryMenu(customId)).toBe(ours); });
});
