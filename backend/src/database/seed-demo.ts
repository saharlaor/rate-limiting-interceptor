import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from './database.options.js';
import { seedDemoAccounts } from './demo-accounts.js';

const database = new DataSource(databaseOptions());
try {
  await database.initialize();
  await seedDemoAccounts(database, process.env);
  console.log('Demo accounts ready.');
} catch {
  console.error(
    'Demo seed failed. Check migrations, the database connection, and the three demo password variables.',
  );
  process.exitCode = 1;
} finally {
  if (database.isInitialized) await database.destroy();
}
