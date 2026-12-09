import 'reflect-metadata';
import { DataSource } from 'typeorm';
import {
  ACTIVITY_RANGES,
  RequestActivityStore,
} from '../activity/request-activity.store.js';
import { databaseOptions } from './database.options.js';

const database = new DataSource(databaseOptions());
try {
  await database.initialize();
  const cutoff = new Date(Date.now() - ACTIVITY_RANGES.week);
  const deleted = await new RequestActivityStore(database).prune(cutoff);
  console.log(`Removed ${deleted} expired quota activity event(s).`);
} catch {
  console.error('Quota activity cleanup failed.');
  process.exitCode = 1;
} finally {
  if (database.isInitialized) await database.destroy();
}
