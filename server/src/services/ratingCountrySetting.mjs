/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { DEFAULT_RATING_COUNTRY, listRatingCountries, normalizeRatingCountry } from '../utils/ageRatings.mjs';
import { ValidationError } from '../utils/appError.mjs';

const RATING_COUNTRY_KEY = 'rating_country';

/** The country whose age ratings are preferred. A missing or unusable value means US. */
export async function readRatingCountry(db) {
  const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [RATING_COUNTRY_KEY]);
  return normalizeRatingCountry(rows[0]?.value) ?? DEFAULT_RATING_COUNTRY;
}

/** Undefined means "not submitted"; anything unsupported is refused. */
export function parseSubmittedRatingCountry(value) {
  if (value === undefined) return undefined;
  const country = normalizeRatingCountry(value);
  if (!country) throw new ValidationError('Choose a rating country from the list.');
  return country;
}

/** The caller owns the transaction. */
export async function saveRatingCountry(client, country) {
  await client.query(`INSERT INTO settings (key, value) VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`, [RATING_COUNTRY_KEY, country]);
}

export async function describeRatingCountry(db) {
  return { rating_country: await readRatingCountry(db), rating_countries: listRatingCountries() };
}