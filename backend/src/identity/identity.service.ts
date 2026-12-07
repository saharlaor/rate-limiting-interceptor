import { PasswordHasher } from '@nestjs/authentication';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Account, type AccountIdentity } from './account.entity.js';

@Injectable()
export class IdentityService {
  constructor(
    @InjectRepository(Account) private readonly accounts: Repository<Account>,
    private readonly hasher: PasswordHasher,
  ) {}

  async verifyPassword(
    email: string,
    password: string,
  ): Promise<AccountIdentity> {
    const account = await this.accounts.findOneBy({
      email: email.trim().toLowerCase(),
    });
    const verified = await this.hasher.verify(password, account?.passwordHash);
    if (!verified || !account) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const { id, email: canonicalEmail, role } = account;
    return { id, email: canonicalEmail, role };
  }

  findIdentity(id: string): Promise<AccountIdentity | null> {
    return this.accounts.findOne({
      where: { id },
      select: { id: true, email: true, role: true },
    });
  }
}
