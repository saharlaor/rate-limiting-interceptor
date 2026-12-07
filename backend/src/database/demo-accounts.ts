import { PasswordHasher } from '@nestjs/authentication';
import type { DataSource } from 'typeorm';
import { Account, type AccountRole } from '../identity/account.entity.js';

const demoAccounts = [
  {
    email: 'admin@example.test',
    role: 'admin',
    passwordKey: 'DEMO_ADMIN_PASSWORD',
  },
  {
    email: 'user1@example.test',
    role: 'user',
    passwordKey: 'DEMO_USER1_PASSWORD',
  },
  {
    email: 'user2@example.test',
    role: 'user',
    passwordKey: 'DEMO_USER2_PASSWORD',
  },
] as const satisfies ReadonlyArray<{
  email: string;
  role: AccountRole;
  passwordKey: string;
}>;

export async function seedDemoAccounts(
  database: DataSource,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const credentials = demoAccounts.map(({ email, role, passwordKey }) => {
    const password = env[passwordKey];
    if (!password || password.length > 1024) {
      throw new Error(
        'All three demo password variables must contain 1 to 1024 characters.',
      );
    }
    return { email, role, password };
  });

  const hasher = new PasswordHasher();
  const accounts = [];
  for (const { email, role, password } of credentials) {
    accounts.push({ email, role, passwordHash: await hasher.hash(password) });
  }
  await database
    .getRepository(Account)
    .createQueryBuilder()
    .insert()
    .values(accounts)
    .onConflict('("email") DO NOTHING')
    .execute();
}
