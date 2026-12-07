import { Check, Column, Entity, PrimaryGeneratedColumn, Unique } from 'typeorm';

export type AccountRole = 'admin' | 'user';

@Entity('accounts')
@Unique('accounts_email_key', ['email'])
@Check('accounts_role_check', "role IN ('admin', 'user')")
export class Account {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'accounts_pkey' })
  id: string;

  @Column({ type: 'varchar', length: 254 })
  email: string;

  @Column({ name: 'password_hash', type: 'text' })
  passwordHash: string;

  @Column({ type: 'varchar', length: 5 })
  role: AccountRole;
}

export type AccountIdentity = Pick<Account, 'id' | 'email' | 'role'>;
