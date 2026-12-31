/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { describe, expect, test } from '@jest/globals';
import { buildSimpleNotificationEmbed } from '../services/discordNotificationBuilder.mjs';

const metadataField = details => {
  const embed = buildSimpleNotificationEmbed(
    { title: 'Example', year: 2020, media_type: 'movie', ...details },
    { method: 'manual', library: { name: 'Example library' } },
    { show_metadata: true },
  );
  return embed.toJSON().fields.find(field => field.name === 'Metadata')?.value;
};

describe('details in a Discord notification', () => {
  test('leave out the artwork address of the media server', () => {
    const details = metadataField({ overview: 'kept', posterPath: 'http://media.example:32400/thumb/1', poster_path: '/abc.jpg' });

    expect(details).toContain('overview: kept');
    expect(details).not.toContain('media.example');
    expect(details).not.toContain('/abc.jpg');
  });

  test('are left out as a whole when only an artwork address is known', () => {
    expect(metadataField({ posterPath: 'http://media.example:32400/thumb/1' })).toBeUndefined();
  });
});
