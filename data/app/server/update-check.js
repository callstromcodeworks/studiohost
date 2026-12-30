#!/usr/bin/env node
// @ts-check
// The background update check. The operating system runs this every few hours, also while OBS is
// closed (see update-schedule.js):  node update-check.js --data <Studio Host data folder>
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkForUpdate, checksEnabled, desktopNotify } from './updates.js';

const at = process.argv.indexOf('--data');
if (at < 0 || !process.argv[at + 1]) { console.error('usage: update-check.js --data <folder>'); process.exit(2); }
const dataDir = resolve(process.argv[at + 1]);

let config = null;
try { config = JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')); } catch { /* not set up yet */ }
if (checksEnabled(config)) {
  try {
    const s = await checkForUpdate({ dataDir, notify: desktopNotify });
    console.log(s.state === 'none' ? 'Studio Host is up to date.' : `Studio Host ${s.version} is available (${s.state}).`);
  } catch (err) {
    console.error(`Could not check for updates: ${err.cause?.message || err.message}`);
    process.exitCode = 1;
  }
}
