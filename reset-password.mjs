import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.GALLERY_DATA_DIR || path.join(__dirname, 'data'));
const dataFile = path.join(dataDir, 'data.json');
const name = process.argv.slice(2).join(' ').trim();
const password = process.env.GALLERY_NEW_PASSWORD || '';

if (!name || !password) {
  console.error('Usage: GALLERY_NEW_PASSWORD="new password" node reset-password.mjs "Member Name"');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const store = new Store(dataFile);
await store.load();
const user = store.getUserByName(name);
if (!user) {
  console.error(`No member named “${name}” was found.`);
  process.exit(1);
}
store.updateUser(user.id, { password });
await store.flush();
console.log(`Password updated for “${user.name}”. They will need to sign in again.`);
