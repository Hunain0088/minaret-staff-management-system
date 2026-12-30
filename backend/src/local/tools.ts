/** A plain menu for the person who looks after the server, so that nobody has to remember commands. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DATA, saveConfig, type LocalConfig } from './config.js';
import { primary, subnet } from './lan.js';
import { fileURLToPath } from 'node:url';

const main = fileURLToPath(new URL('./main.js', import.meta.url));
/** Questions in the console. When the window or the input ends, every further answer is empty. */
/** Answers typed ahead of a question stay for the next one. */
const lines: string[] = [];
export function prompt() {
  const io = createInterface({ input: process.stdin, output: process.stdout }); let wait: ((v: string) => void) | null = null, ended = false;
  io.on('line', (l) => { if (wait) { const w = wait; wait = null; w(l.trim()); } else lines.push(l.trim()); });
  io.on('close', () => { ended = true; wait?.(''); });
  return { ask: (q: string) => { process.stdout.write(`  ${q}: `); return lines.length || ended ? Promise.resolve(lines.shift() ?? '') : new Promise<string>((ok) => { wait = ok; }); }, close: () => io.close() };
}

/** The first Super Administrator, step by step: account, sign-in in the browser, and approval of this computer with its code. */
export async function welcome(open: () => void) {
  const { db } = await import('../db.js'), { SUPER } = await import('../lib/permissions.js');
  const admin = () => db.user.findFirst({ where: { roleKey: SUPER, superAdminSlot: { in: [1, 2] } }, include: { employee: true, devices: true }, orderBy: { superAdminSlot: 'asc' } });
  let a = await admin(); if (a?.devices.some((d) => ['APPROVED', 'ACTIVE'].includes(d.status))) { await db.$disconnect(); return false; }
  const io = prompt();
  try {
    if (!a) {
      console.log('\n  FIRST SUPER ADMINISTRATOR\n  This person controls the whole system.\n');
      let name = ''; for (let i = 0; i < 5 && name.length < 3; i++) name = await io.ask('Full name'); if (name.length < 3) return true;
      const code = ((await io.ask('Employee ID (press Enter for MES-0001)')) || 'MES-0001').toUpperCase();
      spawnSync(process.execPath, [main, 'cli', 'create-super-admin', '--id', code, '--name', name], { stdio: ['ignore', 'inherit', 'inherit'] });
      if (!(a = await admin())) return true;
    } else console.log(`\n  ${a.employee?.fullName} (${a.employee?.employeeCode}) has not registered a device yet.\n  Lost the password? Close this and use ADMIN-TOOLS, option 3.`);
    console.log('\n  NOW, IN THE BROWSER\n   1  Sign in with the name or ID and the password above.\n   2  Press "Request approval". A code appears.\n   3  Come back here and type that code.\n'); open();
    process.stdout.write('  Waiting for the request...');
    for (;;) {
      const d = await db.device.findFirst({ where: { userId: a!.id, status: 'PENDING' } });
      if (d) break; await new Promise((r) => setTimeout(r, 2000));
    }
    console.log(' received.\n');
    for (let i = 0; i < 5; i++) {
      const code = await io.ask('Code shown in the browser'); if (!code) return true;
      if (!spawnSync(process.execPath, [main, 'cli', 'approve-device', '--id', a!.employee!.employeeCode, '--code', code], { stdio: ['ignore', 'inherit', 'inherit'] }).status) { console.log('\n  Go back to the browser. It asks for your fingerprint, face or PIN, and then for an authenticator app\n  (Google Authenticator or Microsoft Authenticator on your phone).'); return true; }
    }
    return true;
  } finally { io.close(); await db.$disconnect(); }
}

/** A new administrator, made on the server itself, so nobody has to be signed in. The password travels in the environment, not in the command line. */
const cliRun = (a: string[], password = '', easy = '') => spawnSync(process.execPath, [main, 'cli', ...a], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, MSMS_NEW_PASSWORD: password, MSMS_EASY_PASSWORD: easy } }).status;
/** Asks for a password until the account exists. An easy one is possible, but only on purpose. */
async function withPassword(ask: (q: string) => Promise<string>, args: string[]) {
  for (let i = 0; i < 4; i++) {
    const pw = await ask('Password (press Enter and one is made for you)'); let r = cliRun(args, pw);
    if (r === 3 && (await ask('Others could guess this password. Type YES to use it anyway, or press Enter to choose another')).toUpperCase() === 'YES') r = cliRun(args, pw, 'YES');
    if (r === 0) return true; if (r !== 3) return false;
  }
  return false;
}
async function createAdmin(ask: (q: string) => Promise<string>) {
  const run = cliRun;
  console.log('   1  Super Administrator: controls everything (at most two)\n   2  School Administration: staff records, attendance, leave, reports\n');
  const kind = ({ 1: 'create-super-admin', 2: 'create-admin' } as Record<string, string>)[await ask('Which kind, 1 or 2')]; if (!kind) return;
  run(['next-id']); const id = (await ask('Employee ID')).toUpperCase(), name = await ask('Full name'); if (!id || name.length < 3) return console.log('  Cancelled: the ID and the full name are needed.');
  if (await withPassword(ask, [kind, '--id', id, '--name', name])) console.log(`  NEXT: ${name} signs in at ${process.env.APP_ORIGIN} with the name or ID and asks to register the device.\n  Then approve it in Device Management, or here with option 2.`);
}
/** START.cmd's neighbour CREATE-ADMIN.cmd: only this one question. */
export async function createAdminOnly() { const io = prompt(); console.log('\n  MINARET STAFF PORTAL: NEW ADMINISTRATOR\n'); await createAdmin(io.ask); io.close(); }
/** Before everything is removed: a clear yes, and whether a copy stays. */
export async function askReset() {
  const io = prompt();
  console.log('\n  MINARET STAFF PORTAL: REMOVE ALL DATA AND START AGAIN\n\n  This removes every account, attendance, leave, department, shift, device and log.\n  Phones keep the certificate, but every device must be approved again.\n');
  const yes = (await io.ask('Type DELETE to continue')) === 'DELETE', keep = yes && !/^n/i.test(await io.ask('Keep a copy of the old data on this computer? Y or N (Enter = Y)')); io.close(); return { yes, keep };
}
/** The one Super Administrator of the empty system. */
export async function resetAdmin() {
  const io = prompt(); console.log('\n  NEW SUPER ADMINISTRATOR\n');
  const name = (await io.ask('Name for signing in (Enter = Super Admin)')) || 'Super Admin', ok = await withPassword(io.ask, ['create-super-admin', '--id', 'MES-0001', '--name', name]); io.close(); return ok;
}
export async function tools(c: LocalConfig) {
  const io = prompt(), ask = io.ask;
  const cli = (...a: string[]) => { spawnSync(process.execPath, [main, 'cli', ...a], { stdio: ['ignore', 'inherit', 'inherit'] }); }, run = (a: string) => spawnSync(process.execPath, [main, a], { stdio: ['ignore', 'inherit', 'inherit'] });
  for (;;) {
    console.log('\n  MINARET STAFF PORTAL: SERVER TOOLS\n\n   1  Create an administrator account\n   2  Approve a device with its code\n   3  Recover an account (new password, removes device)\n   4  Show addresses and state\n   5  Authorize the network this computer is on now\n   6  Make a backup now\n   7  Choose a folder for a second copy of every backup\n   8  Accept a new Wi-Fi (MAC) address for an employee\n   9  Choose the address check: MAC, MAC and IP, or off\n  10  Stop the server\n   0  Close\n');
    const n = await ask('Number'); console.log('');
    if (n === '0' || n === '') break;
    if (n === '1') await createAdmin(ask);
    else if (n === '2') { cli('pending-devices'); const id = await ask('Employee ID'), code = await ask('Code shown on that device'); if (id && code) cli('approve-device', '--id', id, '--code', code); }
    else if (n === '3') { const id = await ask('Employee ID'); if (id && (await ask('Their device and authenticator will be removed. Type YES')) === 'YES') cli('recover-account', '--id', id, '--yes'); }
    else if (n === '4') { run('status'); cli('list-networks'); }
    else if (n === '5') {
      const l = primary(); if (!l) { console.log('  This computer is not on a network.'); continue; }
      console.log(`  Network ${subnet(l)} (${l.name}). Every device on it will be able to open the sign-in page.\n  Do this only on the school's own private Wi-Fi, never on a public one.`);
      if ((await ask('Type YES')) === 'YES') cli('allow-network', '--cidr', subnet(l), '--label', l.name);
    } else if (n === '6') cli('backup');
    else if (n === '7') {
      const d = path.resolve(await ask('Folder on another drive, for example E:\\MinaretBackup'));
      try { mkdirSync(d, { recursive: true }); if (!existsSync(path.join(d, '.msms-external'))) writeFileSync(path.join(d, '.msms-external'), ''); c.externalBackup = d; saveConfig(c); console.log(`  Saved. It is used after the server is stopped and started again.\n  Also copy backupKey from ${path.join(DATA, 'config.json')} to a safe place. Backups cannot be opened without it.`); } catch (e) { console.log(`  ${(e as Error).message}`); }
    } else if (n === '8') { const id = await ask('Employee ID'); if (id) cli('accept-address', '--id', id); }
    else if (n === '9') { const m = ({ 1: 'MAC', 2: 'MAC_IP', 3: 'OFF' } as Record<string, string>)[await ask('1 = MAC address, 2 = MAC and IP address, 3 = off')]; if (m) cli('address-check', '--mode', m); }
    else if (n === '10') { run('stop'); break; }
  }
  io.close();
}
