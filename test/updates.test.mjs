// The update check against a stand-in for GitHub, and what it hands to each operating system.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PACKAGE_MANAGER_TEXT, checkForUpdate, isNewer, isPackageManaged, markLive, readStatus } from '../data/app/server/updates.js';
import { launchAgent, setSchedule, systemdUnits, windowsTask } from '../data/app/server/update-schedule.js';

const BODY = Buffer.from('a package');
const sha = createHash('sha256').update(BODY).digest('hex');
let server, base, release, status, asked, downloads, dir;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/latest') { asked++; res.writeHead(status); return res.end(JSON.stringify(release)); }
    downloads++; res.end(BODY);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.STUDIOHOST_UPDATE_API = `${base}/latest`;
});
after(() => server.close());
beforeEach(() => {
  asked = downloads = 0; status = 200;
  dir = mkdtempSync(join(tmpdir(), 'studiohost-updates-'));
  release = { tag_name: '0.6.0', assets: ['windows-x64-installer.exe', 'windows-x64.zip', 'macos-universal.pkg', 'x86_64-linux-gnu.deb']
    .map((n) => ({ name: `studiohost-0.6.0-${n}`, size: BODY.length, digest: `sha256:${sha}`, browser_download_url: `${base}/${n}` })) };
});
const opts = (more = {}) => ({ dataDir: dir, version: '0.5.0', platform: 'win32', arch: 'x64', managed: false, ...more });

test('versions compare by number', () => {
  assert.ok(isNewer('0.10.0', '0.9.9')); assert.ok(isNewer('1.0.0', '0.99.99'));
  assert.ok(!isNewer('0.5.0', '0.5.0')); assert.ok(!isNewer('0.4.9', '0.5.0'));
});

test('downloads and checks the package for each system', async () => {
  for (const [platform, name] of [['win32', 'windows-x64-installer.exe'], ['darwin', 'macos-universal.pkg'], ['linux', 'x86_64-linux-gnu.deb']]) {
    const s = await checkForUpdate(opts({ platform, force: true }));
    assert.equal(s.state, 'ready');
    assert.equal(s.file, join(dir, 'updates', `studiohost-0.6.0-${name}`));
    assert.deepEqual(readFileSync(s.file), BODY);
  }
  // Only the last one is kept, and it isn't downloaded twice.
  assert.equal(readdirSync(join(dir, 'updates')).filter((f) => f.startsWith('studiohost-')).length, 1);
  await checkForUpdate(opts({ platform: 'linux', force: true }));
  assert.equal(downloads, 3);
});

test('a package manager install is only told about the update, once per version', async () => {
  const said = [];
  const o = opts({ platform: 'linux', managed: true, force: true, notify: async (t) => said.push(t) });
  assert.equal((await checkForUpdate(o)).state, 'package-manager');
  await checkForUpdate(o);
  assert.deepEqual(said, ['An update is available for Studio Host, update it through your package manager']);
  assert.equal(said[0], PACKAGE_MANAGER_TEXT);
  assert.equal(downloads, 0);
  release.tag_name = '0.7.0';
  await checkForUpdate(o);
  assert.equal(said.length, 2);
});

test('a damaged, oversized or misplaced download is not offered', async () => {
  const win = release.assets[0];
  for (const bad of [{ digest: `sha256:${'0'.repeat(64)}` }, { size: 3 }, { digest: null }, { browser_download_url: 'http://example.org/x.exe' }]) {
    release.assets[0] = { ...win, ...bad };
    const s = await checkForUpdate(opts({ force: true }));
    assert.equal(s.state, 'available', JSON.stringify(bad));
    assert.deepEqual(readdirSync(join(dir, 'updates')), ['status.json']);
  }
});

test('nothing released, an older release and odd tags mean up to date', async () => {
  for (const tag of ['0.5.0', '0.4.0', 'latest', '0.6.0-rc1', undefined]) {
    release.tag_name = tag;
    assert.equal((await checkForUpdate(opts({ force: true }))).state, 'none');
  }
  status = 404;
  assert.equal((await checkForUpdate(opts({ force: true }))).state, 'none');
  status = 500;
  await assert.rejects(checkForUpdate(opts({ force: true })), /500/);
});

test('the background check asks once a day, never while OBS is live, and forgets an installed update', async () => {
  markLive(dir, true);
  await checkForUpdate(opts()); assert.equal(asked, 0);
  markLive(dir, false);
  await checkForUpdate(opts()); await checkForUpdate(opts()); assert.equal(asked, 1);
  assert.equal(readStatus(dir, '0.5.0').state, 'ready');
  assert.equal(readStatus(dir, '0.6.0').state, 'none');
});

test('recognizes copies installed by a package manager', () => {
  assert.ok(isPackageManaged('linux', '/usr/share/obs/obs-plugins/studiohost/app'));
  assert.ok(!isPackageManaged('linux', '/usr/local/share/obs/obs-plugins/studiohost/app'));
  assert.ok(!isPackageManaged('linux', '/home/me/.config/obs-studio/plugins/studiohost/data/app'));
  assert.ok(!isPackageManaged('win32', 'C:\\ProgramData\\obs-studio'));
});

const odd = { node: '/opt/a "b" $c/100%/node', script: '/opt/s & t/update-check.js', dataDir: '/home/m/d' };
test('awkward paths are escaped for systemd, launchd and Task Scheduler', () => {
  const unit = systemdUnits(odd)['studiohost-update-check.service'];
  assert.ok(unit.includes('ExecStart="/opt/a \\"b\\" $$c/100%%/node" "/opt/s & t/update-check.js" --data "/home/m/d"'), unit);
  assert.ok(launchAgent(odd).includes('<string>/opt/s &amp; t/update-check.js</string>'));
  assert.ok(windowsTask({ ...odd, node: 'C:\\n.exe' }, 'PC\\Me & Co').includes('<UserId>PC\\Me &amp; Co</UserId>'));
});

test('on Linux the schedule is a systemd user timer that turns on and off', { skip: process.platform !== 'linux' }, async () => {
  const bin = join(dir, 'bin'), log = join(dir, 'calls'), saved = { PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  mkdirSync(bin); writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> ${log}\n`); chmodSync(join(bin, 'systemctl'), 0o755);
  Object.assign(process.env, { PATH: `${bin}:${saved.PATH}`, XDG_CONFIG_HOME: join(dir, 'config') });
  try {
    await setSchedule(true, dir);
    const units = join(dir, 'config/systemd/user');
    assert.deepEqual(readdirSync(units).sort(), ['studiohost-update-check.service', 'studiohost-update-check.timer']);
    await setSchedule(false, dir);
    assert.deepEqual(readdirSync(units), []);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['--user daemon-reload', '--user enable --now studiohost-update-check.timer',
      '--user disable --now studiohost-update-check.timer', '--user daemon-reload']);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.XDG_CONFIG_HOME;
  }
});

// Uses the real Task Scheduler, on a task that is removed again.
test('on Windows the schedule is a task that turns on, runs and turns off', { skip: process.platform !== 'win32' }, async () => {
  const task = `Studio Host update check (${process.env.USERNAME})`;
  const query = () => spawnSync('schtasks.exe', ['/Query', '/TN', task]).status;
  await setSchedule(true, dir);
  assert.equal(query(), 0);
  try {
    // The task has no STUDIOHOST_UPDATE_API, so it asks GitHub itself; any answer writes status.json.
    execFileSync('schtasks.exe', ['/Run', '/TN', task]);
    for (let i = 0; i < 60 && !existsSync(join(dir, 'updates', 'status.json')); i++) await new Promise((r) => setTimeout(r, 1000));
    assert.ok(existsSync(join(dir, 'updates', 'status.json')), execFileSync('schtasks.exe', ['/Query', '/TN', task, '/V', '/FO', 'LIST'], { encoding: 'utf8' }));
  } finally { await setSchedule(false, dir); }
  assert.notEqual(query(), 0);
});
