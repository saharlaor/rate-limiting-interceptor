import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from './database.options.js';

const database = new DataSource(databaseOptions());
try {
  await database.initialize();
  const applied = await database.runMigrations();
  console.log(`Applied ${applied.length} migration(s).`);
} catch {
  console.error(
    'Migration failed. Check the database connection and migration permissions.',
  );
  process.exitCode = 1;
} finally {
  if (database.isInitialized) await database.destroy();
}
