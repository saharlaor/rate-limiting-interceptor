import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import type { AccountIdentity } from '../identity/account.entity.js';
import { SameOriginGuard } from '../identity/session-http.config.js';
import { AdminAccountsService } from './admin-accounts.service.js';
import { AdminOperationsController } from './admin-operations.controller.js';
import { ResetUsageService } from './reset-usage.service.js';

const admin: AccountIdentity = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'admin@example.test',
  role: 'admin',
};
const otherAdmin = '00000000-0000-4000-8000-000000000002';
const targetId = '00000000-0000-4000-8000-000000000003';
const body = {
  operationId: '00000000-0000-4000-8000-000000000004',
  windowEnd: '2026-12-08T12:00:00.000Z',
};

describe('AdminOperationsController session binding', () => {
  const page = vi.fn<AdminAccountsService['page']>();
  const reset = vi.fn<ResetUsageService['reset']>();
  const status = vi.fn<ResetUsageService['status']>();
  let controller: AdminOperationsController;
  const response = { status: vi.fn() } as unknown as Response;

  beforeEach(async () => {
    vi.resetAllMocks();
    const module = await Test.createTestingModule({
      controllers: [AdminOperationsController],
      providers: [
        { provide: AdminAccountsService, useValue: { page } },
        { provide: ResetUsageService, useValue: { reset, status } },
      ],
    })
      .overrideGuard(SameOriginGuard)
      .useValue({})
      .compile();
    controller = module.get(AdminOperationsController);
  });

  it('rejects a role-valid admin mismatch before reading or dispatching', async () => {
    expect(() => controller.accounts(admin, otherAdmin, { limit: 20 })).toThrow(
      ForbiddenException,
    );
    await expect(
      controller.status(admin, otherAdmin, body.operationId),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      controller.reset(admin, otherAdmin, targetId, body, response),
    ).rejects.toMatchObject({
      response: { code: 'ADMIN_ID_MISMATCH' },
    });
    expect(page).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });

  it('dispatches with the authenticated principal and scopes status to that principal', async () => {
    const operation = {
      ...body,
      windowEnd: new Date(body.windowEnd),
      targetId,
      actorId: admin.id,
      action: 'reset_usage' as const,
      outcome: 'pending' as const,
      createdAt: new Date(0),
      resolvedAt: null,
    };
    reset.mockResolvedValue(operation);
    status.mockResolvedValue(operation);
    await expect(
      controller.reset(admin, admin.id, targetId, body, response),
    ).resolves.toEqual(operation);
    expect(reset).toHaveBeenCalledExactlyOnceWith({
      ...body,
      targetId,
      actorId: admin.id,
    });
    await expect(
      controller.status(admin, admin.id, body.operationId),
    ).resolves.toEqual(operation);
    expect(status).toHaveBeenCalledExactlyOnceWith(body.operationId, admin.id);
  });
});
