// A firebase-admin credential backed by the owner's own Firebase CLI login,
// so owner-side tools (ops.mjs, import-cwc.mjs --live) need no service-account
// key on disk. Each token request runs a cheap `firebase` command for that
// account (which refreshes the CLI's token) and reads the token it saved.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';

export function cliCredential(account) {
  return {
    async getAccessToken() {
      execSync(`firebase projects:list --account ${account}`, { stdio: 'ignore', shell: true });
      const cfg = JSON.parse(readFileSync(join(homedir(), '.config', 'configstore', 'firebase-tools.json'), 'utf8'));
      const hit = [{ user: cfg.user, tokens: cfg.tokens }, ...(cfg.additionalAccounts || [])].find((x) => x.user && x.user.email === account);
      if (!hit || !hit.tokens || !hit.tokens.access_token) throw new Error(`No Firebase CLI login for ${account} — run: firebase login:add`);
      return { access_token: hit.tokens.access_token, expires_in: Math.max(60, Math.floor(((hit.tokens.expires_at || Date.now() + 3e6) - Date.now()) / 1000) - 60) };
    }
  };
}
