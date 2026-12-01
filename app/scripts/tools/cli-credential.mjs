// Owner-side tools (ops.mjs, import-cwc.mjs --live) run on the owner's own
// Firebase CLI login — no service-account key. This turns that login into
// Application Default Credentials for this one process: a temporary
// "authorized_user" file (the CLI's own public client + the account's refresh
// token), pointed at by GOOGLE_APPLICATION_CREDENTIALS and deleted on exit.
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

export function useCliLogin(account) {
  const cfg = JSON.parse(readFileSync(join(homedir(), '.config', 'configstore', 'firebase-tools.json'), 'utf8'));
  const hit = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])].find((x) => x.user && x.user.email === account);
  if (!hit || !hit.tokens || !hit.tokens.refresh_token) throw new Error(`No Firebase CLI login for ${account} — run: firebase login:add`);
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  const api = createRequire(join(root, 'firebase-tools', 'package.json'))('./lib/api.js');
  const file = join(tmpdir(), `cd-adc-${process.pid}.json`);
  writeFileSync(file, JSON.stringify({ type: 'authorized_user', client_id: api.clientId(), client_secret: api.clientSecret(), refresh_token: hit.tokens.refresh_token }), { mode: 0o600 });
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
  const clean = () => { try { rmSync(file, { force: true }); } catch { /* gone */ } };
  process.on('exit', clean);
  process.on('SIGINT', () => { clean(); process.exit(130); });
}
