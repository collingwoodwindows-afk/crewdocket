// Rehearsal helper: posts a message into HQ Talk exactly as the app does, then
// waits for the agent's answer and prints it with the cards it made.
import { hqRef } from './lib/fire.mjs';
const text = process.argv.slice(2).join(' ');
const ref = await hqRef();
const at = Date.now();
const doc = await ref.collection('chat').add({ role: 'user', status: 'new', at, text });
console.log('asked:', text);
const until = Date.now() + 9 * 60 * 1000;
while (Date.now() < until) {
  await new Promise((r) => setTimeout(r, 5000));
  const d = (await doc.get()).data();
  if (d.status === 'done' || d.status === 'failed') {
    const ans = await ref.collection('chat').where('at', '>', at).get();
    ans.docs.map((x) => x.data()).filter((m) => m.role !== 'user').forEach((m) => console.log('\nHQ:', m.text));
    const cards = await ref.collection('approvals').where('createdAt', '>', at).get();
    console.log(`\n${cards.size} new cards`);
    cards.docs.map((c) => c.data()).sort((a, b) => a.createdAt - b.createdAt).forEach((c) =>
      console.log(`- [${c.kind}] ${c.batch || c.group || ''} | ${c.title} | ${c.text?.body || JSON.stringify(c.job?.after || c.newJob || '')}`));
    process.exit(0);
  }
}
console.log('timed out');
process.exit(1);
