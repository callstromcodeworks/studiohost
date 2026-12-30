// @ts-check
// Has the operating system run update-check.js in the background, as the current user:
//   Windows  a Task Scheduler task      Linux  a systemd user timer      macOS  a launchd agent
// All of these belong to the user, so the setting in the dock can turn them on and off without an
// administrator, and the notification reaches the user's desktop (a system-wide service can't show one).
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HOURS = 6;
const UNIT = 'studiohost-update-check';
const AGENT = 'com.ccw.studiohost.update-check';
export const TASK_PREFIX = 'Studio Host update check'; // the Windows uninstaller looks for this too

/** @typedef {{node: string, script: string, dataDir: string}} Command */

const exec = promisify(execFile);
/** @param {string} file @param {string[]} args */
const run = (file, args) => exec(file, args, { windowsHide: true, timeout: 20_000 }).catch((err) => {
  throw new Error(`${file} ${args[0]}: ${String(err.stderr || err.message).trim()}`);
});
/** @param {string} s */
const xml = (s) => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);
/** @param {string} path */
const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } };

/** @param {Command} c */
export function systemdUnits({ node, script, dataDir }) {
  const plain = (/** @type {string} */ s) => s.replace(/%/g, '%%');
  const q = (/** @type {string} */ s) => `"${plain(s).replace(/[\\"]/g, '\\$&').replace(/\$/g, '$$$$')}"`;
  return {
    [`${UNIT}.service`]: `# Written by Studio Host. Its "Check for updates automatically" setting removes it.
[Unit]
Description=Studio Host update check
ConditionPathExists=${plain(script)}

[Service]
Type=oneshot
ExecStart=${q(node)} ${q(script)} --data ${q(dataDir)}
Nice=10
`,
    [`${UNIT}.timer`]: `# Written by Studio Host. Its "Check for updates automatically" setting removes it.
[Unit]
Description=Check for Studio Host updates every ${HOURS} hours

[Timer]
OnStartupSec=5min
OnUnitInactiveSec=${HOURS}h

[Install]
WantedBy=timers.target
`,
  };
}

/** @param {Command} c */
export function launchAgent({ node, script, dataDir }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT}</string>
  <key>ProgramArguments</key>
  <array>${[node, script, '--data', dataDir].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>StartInterval</key><integer>${HOURS * 3600}</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
`;
}

/** @param {Command} c @param {string} user */
export function windowsTask({ node, script, dataDir }, user) {
  // conhost --headless runs Node.js without a console window flashing up.
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>Studio Host</Author>
    <Description>Checks for Studio Host updates. Turn it off in Studio Host's Setup tab in OBS.</Description>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <Repetition><Interval>PT${HOURS}H</Interval><Duration>P1D</Duration></Repetition>
      <StartBoundary>2026-01-01T12:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>%SystemRoot%\\System32\\conhost.exe</Command>
      <Arguments>${xml(`--headless "${node}" "${script}" --data "${dataDir}"`)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * Turns the background check on or off. Safe to call at every start: it only changes what differs.
 * @param {boolean} on @param {string} dataDir
 */
export async function setSchedule(on, dataDir, platform = process.platform) {
  const command = { node: process.execPath, script: join(dirname(fileURLToPath(import.meta.url)), 'update-check.js'), dataDir };
  if (platform === 'win32') return scheduleWindows(on, command);
  if (platform === 'darwin') return scheduleMac(on, command);
  if (platform === 'linux') return scheduleLinux(on, command);
}

/** @param {boolean} on @param {Command} command */
async function scheduleLinux(on, command) {
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user');
  const units = systemdUnits(command);
  const timer = `${UNIT}.timer`;
  if (!on) {
    if (!existsSync(join(dir, timer))) return;
    // Remove the files even when systemd can't be asked, so that the check doesn't come back at the next login.
    const stopped = run('systemctl', ['--user', 'disable', '--now', timer]).catch((err) => err);
    const failed = await stopped;
    for (const name of Object.keys(units)) rmSync(join(dir, name), { force: true });
    rmSync(join(dir, 'timers.target.wants', timer), { force: true });
    if (failed instanceof Error) throw failed;
    await run('systemctl', ['--user', 'daemon-reload']);
    return;
  }
  let changed = false;
  for (const [name, text] of Object.entries(units)) {
    if (read(join(dir, name)) === text) continue;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
    changed = true;
  }
  if (changed) await run('systemctl', ['--user', 'daemon-reload']);
  await run('systemctl', ['--user', 'enable', '--now', timer]);
}

/** @param {boolean} on @param {Command} command */
async function scheduleMac(on, command) {
  const path = join(homedir(), 'Library', 'LaunchAgents', `${AGENT}.plist`);
  const domain = `gui/${process.getuid?.()}`;
  const loaded = await run('launchctl', ['print', `${domain}/${AGENT}`]).then(() => true, () => false);
  const text = launchAgent(command);
  if (on && loaded && read(path) === text) return;
  if (loaded) await run('launchctl', ['bootout', `${domain}/${AGENT}`]);
  if (!on) return rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  await run('launchctl', ['bootstrap', domain, path]);
}

/** @param {boolean} on @param {Command} command */
async function scheduleWindows(on, command) {
  const user = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const task = `${TASK_PREFIX} (${process.env.USERNAME})`;
  const exists = await run('schtasks.exe', ['/Query', '/TN', task]).then(() => true, () => false);
  // Remembers what the task was made from: Windows gives its definition back reworded.
  const madeFrom = join(command.dataDir, 'updates', 'task.xml');
  if (!on) {
    if (exists) await run('schtasks.exe', ['/Delete', '/F', '/TN', task]);
    return;
  }
  const text = windowsTask(command, user);
  if (exists && read(madeFrom) === text) return;
  const tmp = join(tmpdir(), `studiohost-task-${process.pid}.xml`);
  writeFileSync(tmp, '\ufeff' + text, 'utf16le');
  try { await run('schtasks.exe', ['/Create', '/F', '/TN', task, '/XML', tmp]); } finally { rmSync(tmp, { force: true }); }
  mkdirSync(dirname(madeFrom), { recursive: true });
  writeFileSync(madeFrom, text);
}
