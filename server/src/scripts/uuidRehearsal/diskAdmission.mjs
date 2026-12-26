/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import fs from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Disk admission before amplification. The estimate is the restored database size times the
 * number of copies (every table counted as cloned, so it errs high); the rehearsal starts
 * only when about twice that is free where the container stores its data: the amplified
 * database and its custom-format dump, then the restored copy and the dump, are never on
 * disk together with a third full copy because the migrated database is dropped before the
 * restore.
 *
 * Free space is measured read-only: `df` inside the rehearsal container on its data
 * directory and its dump directory (the filesystem under the Docker data root). Docker
 * Desktop keeps that filesystem in a growable disk image on the host, so there the host
 * volume holding the image bounds it as well; the smaller value counts. If either cannot
 * be measured the rehearsal refuses rather than guess.
 */

export const DISK_HEADROOM_FACTOR = 2n;

export function decideDiskAdmission({ databaseBytes, copies, freeBytes }) {
  const estimatedBytes = BigInt(databaseBytes) * BigInt(Math.max(1, copies));
  const requiredBytes = DISK_HEADROOM_FACTOR * estimatedBytes;
  if (freeBytes === null || freeBytes === undefined) {
    return { admitted: false, estimatedBytes, requiredBytes, freeBytes: null,
      reason: 'Free space for the rehearsal container could not be measured; refusing to amplify without it.' };
  }
  const free = BigInt(freeBytes);
  if (free < requiredBytes) {
    return { admitted: false, estimatedBytes, requiredBytes, freeBytes: free,
      reason: `About ${formatBytes(requiredBytes)} must be free for ${copies} copies (estimated ${formatBytes(estimatedBytes)}); ` +
        `${formatBytes(free)} is free. Use fewer copies or free disk space.` };
  }
  return { admitted: true, estimatedBytes, requiredBytes, freeBytes: free, reason: null };
}

export function formatBytes(bytes) {
  const value = Number(bytes);
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  let scaled = value;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  return `${scaled.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/** `df -Pk` output to available bytes, or null. */
export function parseDfAvailableBytes(output) {
  const lines = String(output ?? '').trim().split('\n').filter(Boolean);
  const fields = lines.at(-1)?.trim().split(/\s+/) ?? [];
  if (lines.length < 2 || fields.length < 6 || !/^[0-9]+$/.test(fields[3])) return null;
  return BigInt(fields[3]) * 1024n;
}

/** The folder that Docker Desktop for Windows was told to keep its data in, or null when it uses its own. */
function readMovedDataFolder(env, home, fileSystem) {
  try {
    const settings = JSON.parse(fileSystem.readFileSync(join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Docker', 'settings-store.json'), 'utf8'));
    const folder = settings?.CustomWslDistroDir;
    return typeof folder === 'string' && folder.trim() ? folder.trim() : null;
  } catch { return null; }
}

/**
 * Docker Desktop disk-image locations; the first that exists is used. A moved folder has the layout of the usual one and
 * replaces it, because an image left behind there would measure the wrong volume.
 */
export function dockerDesktopDiskImageCandidates({ platform = process.platform, env = process.env, home = os.homedir(), fileSystem = fs } = {}) {
  if (platform === 'win32') {
    const base = readMovedDataFolder(env, home, fileSystem)
      ?? join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Docker', 'wsl');
    return [join(base, 'disk', 'docker_data.vhdx'), join(base, 'data', 'ext4.vhdx')];
  }
  if (platform === 'darwin') return [join(home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms', '0', 'data', 'Docker.raw')];
  return [join(home, '.docker', 'desktop', 'vms', '0', 'data', 'Docker.raw')];
}

function hostFreeBytes(path, fileSystem) {
  const stats = fileSystem.statfsSync(dirname(path));
  return BigInt(stats.bavail) * BigInt(stats.bsize);
}

/**
 * Measures free bytes for the container's storage. `execInContainer(command)` resolves
 * `{ exitCode, output }`; `operatingSystem` is the Docker engine's reported OS.
 * Returns `{ freeBytes, measurements, note }`; `freeBytes` is null when it cannot be measured.
 */
export async function measureRehearsalFreeBytes({ execInContainer, paths, operatingSystem, fileSystem = fs,
  candidates = dockerDesktopDiskImageCandidates() }) {
  const measurements = [];
  for (const path of paths) {
    const result = await execInContainer(['df', '-Pk', path]);
    const free = result.exitCode === 0 ? parseDfAvailableBytes(result.output) : null;
    if (free === null) return { freeBytes: null, measurements, note: `df could not measure ${path} inside the rehearsal container` };
    measurements.push({ where: `container:${path}`, freeBytes: free });
  }
  if (/docker desktop/i.test(String(operatingSystem ?? ''))) {
    const image = candidates.find(candidate => fileSystem.existsSync(candidate));
    if (!image) {
      return { freeBytes: null, measurements, note: 'Docker Desktop disk image not found where Docker Desktop keeps it, so the host side cannot be measured' };
    }
    try {
      measurements.push({ where: 'host:docker-desktop-disk-image-volume', freeBytes: hostFreeBytes(image, fileSystem) });
    } catch {
      return { freeBytes: null, measurements, note: 'the host volume holding the Docker Desktop disk image could not be measured' };
    }
  }
  const freeBytes = measurements.reduce((smallest, entry) => (smallest === null || entry.freeBytes < smallest ? entry.freeBytes : smallest), null);
  return { freeBytes, measurements, note: null };
}
