/**
 * A complete copy of the database, restorable exactly: every collection is
 * written as canonical Extended JSON (dates, ids and numbers keep their types)
 * with its indexes, into backups/<database>-manual-<time>/.
 *
 *   npm run db:backup                         # backs up MONGODB_URI's database (uploaded files' bytes left out)
 *   npm run db:backup -- --with-files         # with them
 *   npm run db:restore -- backups/<folder>    # puts it back (server stopped)
 */
import { MongoClient } from 'mongodb';
import { config } from '../src/config.js';
import { backupDatabase } from '../src/db/backup.js';

const client = new MongoClient(config.mongoUri);
await client.connect();
try {
  // --with-files: uploaded files' bytes too (src/db/backup.js UPLOAD_CHUNKS) - large; mongodump suits them better.
  const { folder, counts, skipped } = await backupDatabase(client.db(), { withFiles: process.argv.includes('--with-files') });
  console.log(`Backed up ${client.db().databaseName} to ${folder}`);
  console.log(counts);
  if (skipped.length) console.log(`Left out (uploaded files' bytes - see the manifest): ${skipped.join(', ')}`);
} finally {
  await client.close();
}
