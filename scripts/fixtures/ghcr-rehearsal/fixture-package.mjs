/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

const fixturePackagePattern = /^ghcr\.io\/cloudbyday90\/(classifarr-release-rehearsal-fixture-[a-z0-9]+(?:-[a-z0-9]+)*)$/u;

export function isFixturePackageId(value) {
  return typeof value === 'string' && /^[1-9][0-9]{0,15}$/u.test(value)
    && Number.isSafeInteger(Number(value)) && String(Number(value)) === value;
}

export function parseFixturePackage(value) {
  if (typeof value !== 'string' || value.length > 128) return null;
  const match = fixturePackagePattern.exec(value);
  if (match?.[0] !== value) return null;
  return {
    name: match[1],
    repository: `cloudbyday90/${match[1]}`,
    settingsUrl: `https://github.com/users/cloudbyday90/packages/container/${match[1]}/settings`,
  };
}
