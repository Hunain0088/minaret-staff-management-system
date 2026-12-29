/**
 * Runs the whole system on one computer, without Docker: database, API, website, HTTPS and the name on the network.
 *   node main.js serve            the server itself (started hidden by "start")
 *   node main.js go                what START.cmd runs: Windows setup if needed, start, first administrator
 *   node main.js start | stop | status
 *   node main.js prepare          creates settings and certificates, prints them as JSON for the setup script
 *   node main.js cli <command>    the same server commands as deploy/msms
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP, applyEnv, buildOf, DATA, HERE, loadConfig, PROGRAM } from './config.js';
import { lans, primary, subnet } from './lan.js';

const c = loadConfig(), logs = path.join(DATA, 'logs'), logFile = path.join(logs, 'server.log'), self = fileURLToPath(import.meta.url);
mkdirSync(logs, { recursive: true }); mkdirSync(path.join(DATA, 'backups'), { recursive: true });
const say = (m: string) => { try { appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch { /* a full disk must not stop attendance */ } };

/** Talks to the running server through this computer only. The token is in the protected settings file. */
const control = (what: string, timeout = 3000) => new Promise<any>((ok) => {
  const r = http.request({ host: '127.0.0.1', port: c.controlPort, path: `/${what}`, method: 'POST', headers: { authorization: c.controlToken }, timeout }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { try { ok(JSON.parse(t)); } catch { ok(null); } }); });
  r.on('timeout', () => r.destroy()); r.on('error', () => ok(null)); r.end();
});

async function serve() {
  const { startDatabase, stopDatabase } = await import('./database.js'), { serverCertificate, caFingerprint } = await import('./certs.js');
  let state = 'starting', problem = '', port80 = true, warning = '';
  const status = () => ({ state, problem, warning, home: process.env.APP_ORIGIN, address: primary()?.address ?? null, port80, pid: process.pid, app: APP });
  let stop: () => Promise<void> = async () => { process.exit(0); };
  const ctl = http.createServer((q, r) => {
    if (q.method !== 'POST' || q.headers.authorization !== c.controlToken || q.headers.origin) return void r.writeHead(403).end();
    r.setHeader('content-type', 'application/json');
    if (q.url === '/stop') { r.end('{"state":"stopping"}'); state = 'stopping'; void stop(); } else r.end(JSON.stringify(status()));
  });
  // Also makes sure that only one server runs: a second one cannot take this port.
  await new Promise<void>((ok, no) => { ctl.once('error', no); ctl.listen(c.controlPort, '127.0.0.1', ok); });
  const fail = async (e: any) => { problem = e?.code === 'EADDRINUSE' ? `Another program on this computer already uses port ${e.port}. Close it (often IIS, Skype, XAMPP or VMware), then start again.` : (e as Error).message; say(`FAILED ${(e as Error).stack}`); state = 'failed'; await stopDatabase().catch(() => {}); setTimeout(() => process.exit(1), 15_000); };
  try {
    say('Starting'); await startDatabase(c);
    applyEnv(c);
    const { bootstrap } = await import('../bootstrap.js'), { createApp, log } = await import('../app.js'), { db } = await import('../db.js'), { env } = await import('../env.js'), { startJobs } = await import('../jobs.js'), { maintenance, rescanBackups } = await import('../modules/backup.js'), { isAuthorizedIp } = await import('../lib/net.js'), { webServers } = await import('./web.js'), { announce } = await import('./mdns.js');
    await bootstrap(); await rescanBackups();
    const addresses = () => lans().map((l) => l.address), web = webServers(createApp(), c.hostname, await serverCertificate(c.hostname, addresses()), c.httpsPort, say);
    const listen = (s: http.Server, port: number) => new Promise<void>((ok, no) => { s.once('error', no); s.listen(port, () => { s.off('error', no); ok(); }); });
    await listen(web.secure as never, c.httpsPort);
    await listen(web.open, c.httpPort).catch((e) => { port80 = false; say(`Port ${c.httpPort} is taken: ${e.message}. The connect page is off.`); });
    const names = announce(c.hostname, say), stopJobs = startJobs(log);
    let known = addresses().join();
    const look = async () => {
      const lan = primary(); env.SERVER_ADDRESS = lan?.address ?? '';
      // Never opened by itself: a laptop carried to another place must not let that network in.
      warning = lan && !(await isAuthorizedIp(lan.address)) ? `This computer is on the network ${subnet(lan)}, which is not authorized. Other devices are refused.` : '';
      if (addresses().join() !== known) { known = addresses().join(); web.secure.setSecureContext({ ...(await serverCertificate(c.hostname, addresses())), minVersion: 'TLSv1.2' }); names.refresh(); say(`Network changed: ${known || 'none'}`); }
    };
    await look(); let failed = 0, busy = false;
    const watch = setInterval(async () => {
      if (busy || maintenance.active) return; busy = true;
      try { await look(); failed = 0; } catch (e) {
        failed++; if (failed < 4) say(`Check failed: ${(e as Error).message.replace(/\s+/g, ' ')}`);
        if (failed === 4) { say('The database does not answer. Restarting it.'); await startDatabase(c).then(() => { failed = 0; say('The database runs again.'); }, (x) => say(`The database could not be restarted: ${x.message}`)); }
      } finally { busy = false; }
    }, 15_000);
    let ending = false;
    stop = async () => {
      if (ending) return; ending = true; say('Stopping'); clearInterval(watch); stopJobs(); names.stop();
      setTimeout(() => process.exit(1), 70_000).unref();
      web.open.close(); web.open.closeAllConnections(); web.secure.close(); web.secure.closeIdleConnections(); setTimeout(() => web.secure.closeAllConnections(), 3000).unref();
      await db.$disconnect().catch(() => {}); await stopDatabase().catch((e) => say(`The database was not stopped: ${e.message}`)); say('Stopped'); process.exit(0);
    };
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => void stop());
    state = 'running'; say(`Running at ${web.home}, addresses ${known || 'none'}, certificate ${await caFingerprint()}`);
  } catch (e) { await fail(e); }
}

async function start() {
  let s = await control('status');
  // An earlier version, or a copy in another folder, is still running: it is replaced, not reused.
  if (s && s.app !== APP) { await replaceRunning(s.pid); s = null; }
  if (!s) {
    if (existsSync(logFile) && statSync(logFile).size > 5e6) { rmSync(`${logFile}.1`, { force: true }); renameSync(logFile, `${logFile}.1`); }
    const out = openSync(logFile, 'a'); spawn(process.execPath, [self, 'serve'], { detached: true, stdio: ['ignore', out, out], windowsHide: true, cwd: DATA }).unref(); closeSync(out);
    process.stdout.write('Starting the server');
  }
  for (let i = 0; i < 240 && s?.state !== 'running'; i++) { if (s?.state === 'failed') { console.log(`\n\nThe server could not start.\n${s.problem}\nDetails: ${logFile}`); process.exitCode = 1; return; } await new Promise((r) => setTimeout(r, 500)); if (i % 4 === 0) process.stdout.write('.'); s = await control('status'); }
  if (s?.state !== 'running') { console.log(`\n\nThe server did not answer. Details: ${logFile}`); process.exitCode = 1; return; }
  show(s);
}
/** Ends a running server completely, also one whose program folder was deleted under it. */
async function replaceRunning(pid?: number) {
  process.stdout.write('Closing the earlier version'); await control('stop');
  for (let i = 0; i < 50; i++) { if (!(await control('status', 500))) { console.log(' done.'); return; } await new Promise((r) => setTimeout(r, 500)); if (i % 4 === 0) process.stdout.write('.'); }
  if (pid) try { process.kill(pid); } catch { /* already gone */ }
  await new Promise((r) => setTimeout(r, 1500)); console.log(' done.');
}
/** Copies the program to its own folder beside the data, then continues from there. Returns false when it already runs from there. */
async function install() {
  const build = buildOf(HERE), same = (a: string, b: string) => path.relative(a, b) === '';
  if (!build || same(HERE, PROGRAM)) return false;
  if (buildOf(PROGRAM) !== build) {
    const s = await control('status'); if (s) await replaceRunning(s.pid);
    await (await import('./database.js')).stopDatabase();
    process.stdout.write('Installing. This takes a minute or two...');
    const fresh = `${PROGRAM}.new`, old = `${PROGRAM}.old`; rmSync(fresh, { recursive: true, force: true }); rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
    cpSync(HERE, fresh, { recursive: true });
    // Windows holds on to files for a moment after a program has ended.
    for (let i = 0; ; i++) try { if (existsSync(PROGRAM)) renameSync(PROGRAM, old); renameSync(fresh, PROGRAM); break; } catch (e) { if (i > 20) throw new Error(`The new version could not be put in place. Close all other windows of this program and start again. (${(e as Error).message})`); await new Promise((r) => setTimeout(r, 1000)); }
    rmSync(old, { recursive: true, force: true }); console.log(' done.');
  }
  const r = spawnSync(path.join(PROGRAM, 'app', 'node', path.basename(process.execPath)), [path.join(PROGRAM, 'app', 'backend', 'dist', 'local', 'main.js'), 'go'], { stdio: 'inherit', cwd: PROGRAM });
  process.exitCode = r.status ?? 1; return true;
}
function show(s: any) {
  console.log(`\n\n  The Minaret Staff Portal is running.\n\n  On this computer:      ${s.home}\n  On phones, same Wi-Fi: ${s.address ? (s.port80 ? `http://${s.address}${c.httpPort === 80 ? '' : `:${c.httpPort}`}` : s.home) : 'this computer is not on a network'}\n${s.warning ? `\n  NOTE: ${s.warning}\n  Use ADMIN-TOOLS, option 5, to authorize it.\n` : ''}`);
}
async function status() { const s = await control('status'); if (s?.state === 'running') show(s); else { console.log(s ? `The server is ${s.state}. ${s.problem}` : 'The server is not running.'); process.exitCode = 1; } }
async function stopServer() { if (!(await control('stop'))) return console.log('The server is not running.'); process.stdout.write('Stopping'); for (let i = 0; i < 160; i++) { await new Promise((r) => setTimeout(r, 500)); if (!(await control('status', 500))) return console.log(' done.'); if (i % 4 === 0) process.stdout.write('.'); } console.log('\nStill stopping. Wait a minute before switching the computer off.'); }

/** An empty system. The old database is moved aside first, so that nothing is lost if the new one cannot be started. */
async function reset() {
  const t = await import('./tools.js'), { yes, keep } = await t.askReset(); if (!yes) return console.log('  Nothing was changed.');
  if (await control('status')) await stopServer();
  await (await import('./database.js')).stopDatabase();
  const dir = path.join(DATA, 'database'), backups = path.join(DATA, 'backups'), old = path.join(DATA, `old-data-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`);
  const move = async (from: string, to: string) => { for (let i = 0; existsSync(from); i++) try { renameSync(from, to); } catch (e) { if (i > 20) throw e; await new Promise((r) => setTimeout(r, 500)); } };
  mkdirSync(old, { recursive: true });
  try { await move(dir, path.join(old, 'database')); await move(backups, path.join(old, 'backups')); } catch { await move(path.join(old, 'database'), dir); process.exitCode = 1; return console.log('  The old data is still in use. Restart the computer and try again. Nothing was changed.'); }
  mkdirSync(backups, { recursive: true }); await start();
  if (process.exitCode) { await stopServer(); await (await import('./database.js')).stopDatabase(); rmSync(dir, { recursive: true, force: true }); rmSync(backups, { recursive: true, force: true }); await move(path.join(old, 'database'), dir); await move(path.join(old, 'backups'), backups); return console.log('  The empty system could not be started. The old data was put back.'); }
  if (keep) console.log(`  The old data is kept in ${old}\n  Delete that folder when you are sure.`); else { rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); console.log('  The old data was deleted.'); }
  applyEnv(c); if (!(await t.resetAdmin())) return console.log('  No account was made. Open CREATE-ADMIN.cmd.');
  const { openBrowser } = await import('./windows.js'); await t.welcome(() => openBrowser(process.env.APP_ORIGIN!));
}

const [what, ...rest] = process.argv.slice(2);
if (what === 'serve') { process.on('unhandledRejection', (e) => say(`Unhandled: ${(e as Error)?.stack ?? e}`)); await serve().catch((e) => { say(`FAILED ${e.stack}`); process.exit(e.code === 'EADDRINUSE' ? 0 : 1); }); }
else if (what === 'start') await start();
else if (what === 'go') { let moved = false; try { moved = await install(); } catch (e) { console.log(`\n${(e as Error).message}`); process.exitCode = 1; moved = true; } if (!moved) { const { windowsSetup, openBrowser, startWithWindows } = await import('./windows.js'); if (await windowsSetup(c)) { await start(); if (!process.exitCode) { applyEnv(c); const open = () => openBrowser(process.env.APP_ORIGIN!), first = await (await import('./tools.js')).welcome(open); await startWithWindows(self, first); if (!first) open(); } } } }
else if (what === 'stop') await stopServer();
else if (what === 'forget') { await stopServer(); rmSync(path.join(DATA, 'windows-setup.json'), { force: true }); console.log(`The staff data is kept in ${DATA}`); }
else if (what === 'status') await status();
else if (what === 'prepare') { const { serverCertificate, caFile, caFingerprint } = await import('./certs.js'); await serverCertificate(c.hostname, lans().map((l) => l.address)); console.log(JSON.stringify({ hostname: c.hostname, ca: caFile, fingerprint: await caFingerprint(), httpPort: c.httpPort, httpsPort: c.httpsPort })); }
else if (what === 'cli') { applyEnv(c); process.argv.splice(2, process.argv.length, ...rest); await import('../cli.js'); }
else if ((what === 'create-admin' || what === 'reset') && buildOf(HERE) && path.resolve(HERE) !== path.resolve(PROGRAM)) {
  // The downloaded folder only hands over to the installed program, so that two versions never work on the same database.
  if (buildOf(PROGRAM) && buildOf(PROGRAM) === buildOf(HERE)) process.exitCode = spawnSync(path.join(PROGRAM, 'app', 'node', path.basename(process.execPath)), [path.join(PROGRAM, 'app', 'backend', 'dist', 'local', 'main.js'), what], { stdio: 'inherit', cwd: PROGRAM }).status ?? 1;
  else { console.log('\n  Double-click START.cmd in this folder first. When the server is running, open this file again.'); process.exitCode = 1; }
}
else if (what === 'create-admin') { if ((await control('status'))?.state !== 'running') await start(); if (!process.exitCode) { applyEnv(c); await (await import('./tools.js')).createAdminOnly(); } }
else if (what === 'reset') await reset();
else if (what === 'tools') { applyEnv(c); await (await import('./tools.js')).tools(c); }
else { console.log('Use: go, start, stop, status, tools, cli <command>'); process.exitCode = 1; }
