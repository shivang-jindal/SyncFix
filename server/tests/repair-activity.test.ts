/**
 * Repair activity audit trail.
 *
 * The per-issue view already showed attempts; this covers the
 * organization-wide view: every attempt keeps its actor, action, outcome and
 * the issue/job it belongs to, and it is tenant-scoped.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { RepairContext } from '@syncfix/shared';

import { createTestContext, seedSyncJob, seedTenant } from './harness.js';

describe('Repair activity audit trail', () => {
  let ctx: Awaited<ReturnType<typeof createTestContext>>;
  let tenant: Awaited<ReturnType<typeof seedTenant>>;
  let fixture: Awaited<ReturnType<typeof seedSyncJob>>;
  let sequence = 0;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    sequence += 1;
    tenant = await seedTenant(ctx, {
      email: `repair-${sequence}@example.com`,
      organizationName: `Repair Org ${sequence}`,
    });
    fixture = await seedSyncJob(ctx, tenant);
  });

  function repairContext(): RepairContext {
    return {
      organizationId: tenant.organization.id,
      actorUserId: tenant.user.id,
      mayRepairDestructively: true,
      requestId: null,
      ipAddress: null,
    };
  }

  async function recordIssue(overrides: {
    issueType?: 'transform_failed' | 'destination_write_failed';
    retryable?: boolean;
    recordKey?: string | null;
  } = {}): Promise<string> {
    return ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      syncRunId: null,
      recordKey: overrides.recordKey === undefined ? 'rec-1' : overrides.recordKey,
      issueType: overrides.issueType ?? 'transform_failed',
      severity: 'warning',
      errorCode: 'mapping_failed',
      safeMessage: 'A record failed.',
      retryable: overrides.retryable ?? true,
    });
  }

  it('lists an attempt with its actor, action, outcome and issue', async () => {
    const issueId = await recordIssue();
    const skipped = await ctx.services.repairs.skip({
      ctx: repairContext(),
      issueId,
      reason: 'Known bad row, handled upstream',
    });
    expect(skipped.status).toBe('succeeded');

    const page = await ctx.services.repairs.activity(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'all',
      status: 'all',
    });

    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      issueId,
      issueType: 'transform_failed',
      syncJobId: fixture.job.id,
      syncJobName: fixture.job.name,
      action: 'skip',
      status: 'succeeded',
      initiatedByName: 'Test Owner',
    });
    expect(page.items[0]?.finishedAt).not.toBeNull();
  });

  it('filters by action and outcome', async () => {
    const issueId = await recordIssue();
    await ctx.services.repairs.skip({ ctx: repairContext(), issueId, reason: 'skip me' });

    const retries = await ctx.services.repairs.activity(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'retry',
      status: 'all',
    });
    expect(retries.total).toBe(0);

    const skips = await ctx.services.repairs.activity(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'skip',
      status: 'succeeded',
    });
    expect(skips.total).toBe(1);
  });

  it('keeps a rejected attempt visible instead of dropping it', async () => {
    const issueId = await recordIssue({
      issueType: 'destination_write_failed',
      retryable: false,
    });

    const result = await ctx.services.repairs.retry({
      ctx: repairContext(),
      issueId,
      replayFromSource: false,
    });
    expect(result.status).toBe('rejected');

    const page = await ctx.services.repairs.activity(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'retry',
      status: 'rejected',
    });
    expect(page.total).toBe(1);
    expect(page.items[0]?.safeMessage).toMatch(/not idempotent/i);
  });

  it('scopes the trail to one organization', async () => {
    const issueId = await recordIssue();
    await ctx.services.repairs.skip({ ctx: repairContext(), issueId, reason: 'skip me' });

    const other = await seedTenant(ctx, {
      email: 'other-repair@example.com',
      organizationName: 'Other Repair Org',
    });
    const page = await ctx.services.repairs.activity(other.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'all',
      status: 'all',
    });
    expect(page.total).toBe(0);
  });
});
