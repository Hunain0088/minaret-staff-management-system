/** The few changes Windows itself needs. They are explained first, need the administrator prompt, and REMOVE.cmd takes them back. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { APP, DATA, HERE, PROGRAM, type LocalConfig } from './config.js';
import { prompt } from './tools.js';

const win = process.platform === 'win32', mark = path.join(DATA, 'windows-setup.json'), ps = (...a: string[]) => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...a], { stdio: 'inherit' });
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export async function windowsSetup(c: LocalConfig) {
  if (!win || process.env.MSMS_SKIP_WINDOWS) return true;
  const { serverCertificate, caFile, caFingerprint } = await import('./certs.js'), { lans } = await import('./lan.js');
  await serverCertificate(c.hostname, lans().map((l) => l.address));
  const want = JSON.stringify({ host: c.hostname, certificate: await caFingerprint(), node: process.execPath });
  // Also done again when the certificate has gone missing: without it the browser refuses the fingerprint and PIN check. Any other outcome of this look counts as fine.
  if (existsSync(mark) && readFileSync(mark, 'utf8') === want && ps('-Command', "if (Get-ChildItem Cert:\\LocalMachine\\Root | Where-Object { $_.Subject -like '*Minaret Staff System CA*' }) { exit 0 } else { exit 9 }").status !== 9) return true;
  console.log(`\n  MINARET STAFF PORTAL: SETTING UP THIS COMPUTER\n\n  Windows will ask for permission once. These four things are changed:\n
   1  The name ${c.hostname} is added to this computer's hosts file.
   2  The school's own certificate is trusted on this computer. It can only vouch for
      ${c.hostname} and private network addresses, not for any other website.
   3  The firewall lets devices on the SAME local network reach this program
      (ports ${c.httpPort}, ${c.httpsPort} and 5353). Nothing is opened to the internet.
   4  If Windows treats your Wi-Fi as "Public", you are asked whether it is your own.\n
  REMOVE.cmd takes all of this back.\n`);
  const io = prompt(), yes = /^y(es)?$/i.test(await io.ask('Continue? Type Y')); io.close(); if (!yes) return false;
  const script = path.join(APP, 'windows', 'setup.ps1'), args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`, '-HostName', c.hostname, '-Ca', `"${caFile}"`, '-Node', `"${process.execPath}"`, '-HttpPort', String(c.httpPort), '-HttpsPort', String(c.httpsPort)];
  const r = ps('-Command', `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList ${q(args.join(' '))}; exit $p.ExitCode } catch { exit 5 }`);
  if (r.status) { console.log('\n  The setup was not completed, so the system was not started. Run START.cmd again and choose Yes when Windows asks.'); return false; }
  writeFileSync(mark, want); return true;
}
export const openBrowser = (url: string) => { if (win && !process.env.MSMS_SKIP_WINDOWS) spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).unref(); else console.log(`  Open ${url}`); };

/** A shortcut in the user's Startup folder. Asked once; after that it only follows the folder if the program was moved. */
export async function startWithWindows(main: string, ask: boolean) {
  if (!win || process.env.MSMS_SKIP_WINDOWS) return;
  // A shortcut on the desktop, so that the downloaded folder is not needed any more.
  if (HERE === PROGRAM) ps('-Command', `$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Minaret Staff Portal.lnk')); $s.TargetPath = ${q(path.join(PROGRAM, 'START.cmd'))}; $s.WorkingDirectory = ${q(PROGRAM)}; $s.Save()`);
  const link = path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Minaret Staff Portal.lnk');
  if (!existsSync(link)) { if (!ask) return; const io = prompt(), yes = /^y(es)?$/i.test(await io.ask('\n  Start the server by itself whenever you sign in to Windows? Type Y or N')); io.close(); if (!yes) return; }
  ps('-Command', `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(link)}); $s.TargetPath = ${q(process.execPath)}; $s.Arguments = ${q(`"${main}" start`)}; $s.WorkingDirectory = ${q(DATA)}; $s.WindowStyle = 7; $s.Save()`);
}
