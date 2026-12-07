import {
  AuthenticationStorage,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, LessThanOrEqual, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity.js';
import { Session } from './session.entity.js';

function toRecord({
  id,
  userId,
  createdAt,
  expiresAt,
  lastActiveAt,
  mfa,
  metadata,
}: Session): SessionRecord {
  return {
    id,
    userId,
    createdAt,
    expiresAt,
    lastActiveAt,
    ...(mfa === null ? {} : { mfa }),
    ...(metadata === null ? {} : { metadata }),
  };
}

@Injectable()
export class PostgresSessionStore implements SessionStore {
  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ sessions: this });
  }

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const row = await this.sessions.findOneBy({ id });
    return row ? toRecord(row) : undefined;
  }

  async createSession({
    id,
    userId,
    createdAt,
    expiresAt,
    lastActiveAt,
    mfa,
    metadata,
  }: SessionRecord): Promise<void> {
    await this.sessions.delete({ expiresAt: LessThanOrEqual(createdAt) });
    await this.sessions.insert({
      id,
      userId,
      createdAt,
      expiresAt,
      lastActiveAt,
      mfa,
      metadata: metadata as QueryDeepPartialEntity<Session>['metadata'],
    });
  }

  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    await this.sessions.update(
      { id, lastActiveAt: LessThan(lastActiveAt) },
      { lastActiveAt },
    );
  }

  async deleteSession(id: string): Promise<boolean> {
    return (await this.sessions.delete({ id })).affected === 1;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    return (await this.sessions.findBy({ userId })).map(toRecord);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.sessions.delete({ userId });
  }
}
