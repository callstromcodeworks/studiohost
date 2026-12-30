// @ts-check
// Looks for a newer Studio Host on GitHub. Used by update-check.js, which the operating system runs
// in the background (see update-schedule.js), and by the server for "Check now" and the dock's notice.
// Both keep what they found in <data folder>/updates/status.json.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const REPO = 'callstromcodeworks/studiohost';
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOUR = 3600_000;
/** How long the server's "OBS is live" mark counts; the server renews it every minute. */
const LIVE_FOR = 3 * 60_000;

export const PACKAGE_MANAGER_TEXT = 'An update is available for Studio Host, update it through your package manager';

/**
 * @typedef {Object} UpdateStatus
 * @property {number} checkedAt
 * @property {'none' | 'package-manager' | 'ready' | 'available'} state  none: up to date. package-manager: the
 *   system's package manager installs it. ready: downloaded to `file`. available: could not be downloaded.
 * @property {string} [version]   the newer version
 * @property {string} [url]       its release page
 * @property {string} [file]
 * @property {string} [sha256]
 * @property {string} [notified]  the version the desktop notification was shown for
 */

/** @param {string} path @returns {any} */
function readJson(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }

/** The installed version. `installed` is false when running from a source checkout. */
export function currentVersion() {
  const built = readJson(join(APP_DIR, '..', 'version.json'));
  if (built?.version) return { version: String(built.version), installed: true };
  return { version: String(readJson(join(APP_DIR, '..', '..', 'package.json'))?.version || '0.0.0'), installed: false };
}

/** What was chosen in the Windows installer; undefined when it wasn't used. @returns {boolean | undefined} */
export function installerChoice() {
  const v = readJson(join(APP_DIR, '..', 'install.json'))?.checkForUpdates;
  return typeof v === 'boolean' ? v : undefined;
}

/** Whether to check: the setting in the dock, else the installer's choice, else on. @param {{checkForUpdates?: boolean} | null} config */
export const checksEnabled = (config) => config?.checkForUpdates ?? installerChoice() ?? true;

/** @param {string} a @param {string} b  Both like 1.2.3. */
export function isNewer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** True when Studio Host lies where a Linux package manager puts files, rather than a copy made by hand. */
export function isPackageManaged(platform = process.platform, dir = APP_DIR) {
  if (platform !== 'linux') return false;
  try { dir = realpathSync(dir); } catch { /* use it as it is */ }
  return /^\/(usr(?!\/local\/)|nix|gnu|app|snap)\//.test(dir);
}

/** The release file for a system. @param {string} version */
export function packageName(version, platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return `studiohost-${version}-windows-x64-installer.exe`;
  if (platform === 'darwin') return `studiohost-${version}-macos-universal.pkg`;
  if (platform === 'linux' && arch === 'x64') return `studiohost-${version}-x86_64-linux-gnu.deb`;
  return null;
}

/** @param {string} dataDir */
const folder = (dataDir) => join(dataDir, 'updates');
/** @param {string} dataDir */
const livePath = (dataDir) => join(folder(dataDir), 'live');

/** Marks OBS as streaming or recording (or not), so that nothing is downloaded or shown meanwhile. @param {string} dataDir @param {boolean} on */
export function markLive(dataDir, on) {
  if (!on) return rmSync(livePath(dataDir), { force: true });
  mkdirSync(folder(dataDir), { recursive: true });
  writeFileSync(livePath(dataDir), '');
}
/** @param {string} dataDir */
function isLive(dataDir) { try { return Date.now() - statSync(livePath(dataDir)).mtimeMs < LIVE_FOR; } catch { return false; } }

/** The last result, as far as it still applies to the installed version. @param {string} dataDir @returns {UpdateStatus} */
export function readStatus(dataDir, version = currentVersion().version) {
  /** @type {UpdateStatus | null} */
  const s = readJson(join(folder(dataDir), 'status.json'));
  if (!s || typeof s.checkedAt !== 'number') return { checkedAt: 0, state: 'none' };
  if (s.state === 'none' || !s.version || !isNewer(s.version, version)) return { checkedAt: s.checkedAt, state: 'none' };
  if (s.state === 'ready' && !(s.file && existsSync(s.file))) return { ...s, state: 'available', file: undefined };
  return s;
}

/** @param {string} dataDir @param {UpdateStatus} status */
function writeStatus(dataDir, status) {
  const path = join(folder(dataDir), 'status.json');
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(status, null, 2) + '\n');
  renameSync(tmp, path);
  return status;
}

/** Deletes downloads other than `keep`. @param {string} dataDir @param {string} [keep] */
function clearDownloads(dataDir, keep) {
  for (const name of readdirSync(folder(dataDir))) {
    if (name.startsWith('studiohost-') && name !== keep) rmSync(join(folder(dataDir), name), { force: true });
  }
}

/** @param {string} file @param {string} sha256 */
export async function matchesHash(file, sha256) {
  if (!existsSync(file)) return false;
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex') === sha256;
}

/** @param {string} url @param {string} file @param {string} sha256 @param {number} size */
async function download(url, file, sha256, size) {
  const part = `${file}.${process.pid}.part`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'StudioHost' }, signal: AbortSignal.timeout(HOUR / 2) });
    if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
    const hash = createHash('sha256');
    let got = 0;
    const check = new Transform({ transform(chunk, _enc, done) {
      got += chunk.length;
      if (got > size) return done(new Error('the download is larger than it should be'));
      hash.update(chunk); done(null, chunk);
    } });
    await pipeline(/** @type {any} */ (res.body), check, createWriteStream(part));
    if (hash.digest('hex') !== sha256) throw new Error('the download is damaged (its checksum is wrong)');
    renameSync(part, file);
  } finally { rmSync(part, { force: true }); }
}

/**
 * Checks GitHub's latest release and, when it is newer, downloads the package for this system.
 * Throws when GitHub can't be reached. Pre-releases and drafts are never "latest" there.
 * @param {{dataDir: string, force?: boolean, version?: string, platform?: NodeJS.Platform, arch?: NodeJS.Architecture, managed?: boolean,
 *   notify?: (text: string) => Promise<any>}} opts  force: also when checked recently or while OBS is live
 * @returns {Promise<UpdateStatus>}
 */
export async function checkForUpdate({ dataDir, force = false, version = currentVersion().version, platform = process.platform, arch = process.arch, managed = isPackageManaged(platform), notify }) {
  const before = readStatus(dataDir, version);
  if (!force) {
    if (isLive(dataDir)) return before;
    // The background check runs every few hours, to catch up after being offline or live; asking GitHub
    // once a day is enough. A failed download is tried again each time.
    if (before.state !== 'available' && Date.now() - before.checkedAt < 20 * HOUR) return before;
  }
  mkdirSync(folder(dataDir), { recursive: true });
  const api = process.env.STUDIOHOST_UPDATE_API || `https://api.github.com/repos/${REPO}/releases/latest`;
  const downloads = process.env.STUDIOHOST_UPDATE_API ? new URL(api).origin + '/' : `https://github.com/${REPO}/releases/download/`;

  const res = await fetch(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'StudioHost' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok && res.status !== 404) throw new Error(`GitHub answered ${res.status}`); // 404: nothing released yet
  const release = res.ok ? await res.json() : null;
  const latest = /^v?(\d+\.\d+\.\d+)$/.exec(String(release?.tag_name || ''))?.[1];
  if (!latest || !isNewer(latest, version)) {
    clearDownloads(dataDir);
    return writeStatus(dataDir, { checkedAt: Date.now(), state: 'none' });
  }

  /** @type {UpdateStatus} */
  const status = { checkedAt: Date.now(), state: 'available', version: latest, url: `https://github.com/${REPO}/releases/tag/${release.tag_name}`, notified: before.version === latest ? before.notified : undefined };
  const name = packageName(latest, platform, arch);
  const asset = name && (release.assets || []).find((/** @type {any} */ a) => a.name === name);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset?.digest || ''))?.[1];
  if (managed) {
    status.state = 'package-manager';
  } else if (asset && sha256 && String(asset.browser_download_url).startsWith(downloads)) {
    const file = join(folder(dataDir), name);
    clearDownloads(dataDir, name);
    try {
      if (!(await matchesHash(file, sha256))) await download(asset.browser_download_url, file, sha256, Number(asset.size));
      Object.assign(status, { state: 'ready', file, sha256 });
    } catch (err) { console.error(`[updates] could not download ${name}: ${err.message}`); }
  }

  if (notify && status.notified !== latest) {
    const text = status.state === 'package-manager' ? PACKAGE_MANAGER_TEXT
      : status.state === 'ready' ? `Studio Host ${latest} is ready to install. Open OBS to install it.`
        : `Studio Host ${latest} is available. Open OBS for the download link.`;
    try { await notify(text); status.notified = latest; } catch (err) { console.error(`[updates] could not show a notification: ${err.message}`); }
  }
  return writeStatus(dataDir, status);
}

const run = promisify(execFile);

/** Shows a desktop notification. `text` must hold no quotes. @param {string} text */
export async function desktopNotify(text, platform = process.platform) {
  const title = 'Studio Host';
  if (platform === 'darwin') return run('osascript', ['-e', `display notification "${text}" with title "${title}"`]);
  if (platform === 'win32') {
    // Windows shows notifications only for registered apps; PowerShell is one.
    const script = `
      [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
      $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent('ToastText02')
      $lines = $xml.GetElementsByTagName('text')
      $lines.Item(0).AppendChild($xml.CreateTextNode('${title}')) > $null
      $lines.Item(1).AppendChild($xml.CreateTextNode('${text}')) > $null
      $app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
      [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))`;
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, 'utf16le').toString('base64')], { windowsHide: true });
  }
  return run('notify-send', ['--app-name', title, title, text]).catch(() => run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications',
    '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.Notify', title, '0', '', title, text, '[]', '{}', '-1']));
}
