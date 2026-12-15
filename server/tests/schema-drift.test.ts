/**
 * Schema drift dashboard.
 *
 * Drift is only useful if the field names survive the round trip: the engine
 * stores them on a redacted issue, the job summary and the dashboard read them
 * back, and acknowledging a finding resolves it without hiding future drift.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { RepairContext } from '@syncfix/shared';

import { createTestContext, seedSyncJob, seedTenant } from './harness.js';

describe('Schema drift dashboard', () => {
  let ctx: Awaited<ReturnType<typeof createTestContext>>;
  let tenant: Awaited<ReturnType<typeof seedTenant>>;
  let fixture: Awaited<ReturnType<typeof seedSyncJob>>;
  let sequence = 0;

  beforeAll(async () => {
    // One embedded PostgreSQL boot for the whole file; each test gets its own
    // organization, which is also what tenant scoping is checked against.
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    sequence += 1;
    tenant = await seedTenant(ctx, {
      email: `drift-${sequence}@example.com`,
      organizationName: `Drift Org ${sequence}`,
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

  async function recordDrift(fields: string[], jobId = fixture.job.id): Promise<string> {
    return ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: jobId,
      syncRunId: null,
      recordKey: null,
      issueType: 'schema_drift',
      severity: 'warning',
      errorCode: 'unknown_source_fields',
      safeMessage: `The source returned ${fields.length} field(s) SyncFix has not seen before.`,
      redactedPayload: { unknownFields: fields },
      retryable: false,
    });
  }

  it('reads the stored field names back for the dashboard and the job summary', async () => {
    const issueId = await recordDrift(['loyalty_tier', 'preferred_locale']);

    const page = await ctx.services.issues.driftList(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      status: 'open',
    });

    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      issueId,
      syncJobId: fixture.job.id,
      syncJobName: fixture.job.name,
      status: 'open',
      unknownFields: ['loyalty_tier', 'preferred_locale'],
    });

    const summary = await ctx.services.syncJobs.toListItem(fixture.job, 'all time');
    expect(summary.schemaDrift.detected).toBe(true);
    expect(summary.schemaDrift.unknownSourceFields).toEqual(['loyalty_tier', 'preferred_locale']);
  });

  it('acknowledges a finding, records the attempt and keeps it out of the open view', async () => {
    const issueId = await recordDrift(['new_field']);

    const result = await ctx.services.repairs.acknowledgeDrift({
      ctx: repairContext(),
      issueId,
      note: 'Mapping update scheduled',
    });
    expect(result.status).toBe('succeeded');

    const open = await ctx.services.issues.driftList(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      status: 'open',
    });
    expect(open.total).toBe(0);

    const all = await ctx.services.issues.driftList(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      status: 'all',
    });
    expect(all.total).toBe(1);
    expect(all.items[0]?.resolutionReason).toContain('Mapping update scheduled');

    const detail = await ctx.services.issues.detail(tenant.organization.id, issueId);
    expect(detail.status).toBe('resolved');
    expect(detail.repairAttempts[0]).toMatchObject({ action: 'resolve', status: 'succeeded' });
  });

  it('refuses to acknowledge an issue that is not schema drift', async () => {
    const issueId = await ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      syncRunId: null,
      recordKey: 'rec-1',
      issueType: 'transform_failed',
      severity: 'warning',
      errorCode: 'mapping_failed',
      safeMessage: 'Transform failed.',
      retryable: true,
    });

    await expect(
      ctx.services.repairs.acknowledgeDrift({ ctx: repairContext(), issueId }),
    ).rejects.toThrow(/schema drift/i);
  });

  it('never shows another organization the drift', async () => {
    await recordDrift(['secret_field']);
    const other = await seedTenant(ctx, {
      email: 'other-drift@example.com',
      organizationName: 'Other Drift Org',
    });

    const page = await ctx.services.issues.driftList(other.organization.id, {
      page: 1,
      pageSize: 10,
      status: 'all',
    });
    expect(page.total).toBe(0);
  });

  it('treats a finding without a stored field list as empty, not as a crash', async () => {
    await ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      syncRunId: null,
      recordKey: null,
      issueType: 'schema_drift',
      severity: 'warning',
      errorCode: 'unknown_source_fields',
      safeMessage: 'Older finding without a payload.',
      redactedPayload: null,
      retryable: false,
    });

    const page = await ctx.services.issues.driftList(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      status: 'open',
    });
    expect(page.items[0]?.unknownFields).toEqual([]);
  });
});
