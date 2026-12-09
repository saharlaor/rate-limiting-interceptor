import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions.js';
import { Account } from '../identity/account.entity.js';
import { Session } from '../identity/session.entity.js';
import { CreateIdentity1796515200000 } from './migrations/1796515200000-create-identity.js';
import { CreateAdminOperations1796601600000 } from './migrations/1796601600000-create-admin-operations.js';

import { AddExtraRequests1796688000000 } from './migrations/1796688000000-add-extra-requests.js';

import { AddQuotaPolicy1796774400000 } from './migrations/1796774400000-add-quota-policy.js';

import { CreateRequestActivity1796860800000 } from './migrations/1796860800000-create-request-activity.js';

export function databaseOptions(): PostgresConnectionOptions {
  return {
    type: 'postgres',
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'rate_limiter',
    username: process.env.POSTGRES_USER ?? 'rate_limiter',
    password: process.env.POSTGRES_PASSWORD ?? '',
    entities: [Account, Session],
    migrations: [
      CreateIdentity1796515200000,
      CreateAdminOperations1796601600000,
      AddExtraRequests1796688000000,
      AddQuotaPolicy1796774400000,
      CreateRequestActivity1796860800000,
    ],
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    uuidExtension: 'pgcrypto',
  };
}
