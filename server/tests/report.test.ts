/**
 * Sync health report.
 *
 * Percentages and error totals are only useful if they are measured: the
 * recurring-errors block must report the real affected job count and the real
 * last-seen time, never a placeholder.
 */

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { syncIssues } from '../src/db/schema.js';
import { resolveWindow } from '../src/services/report.service.js';
import { createTestContext, seedSyncJob, seedTenant } from './harness.js';

describe('Sync health report', () => {
  let ctx: Awaited<ReturnType<typeof createTestContext>>;
  let tenant: Awaited<ReturnType<typeof seedTenant>>;
  let firstJob: Awaited<ReturnType<typeof seedSyncJob>>;
  let secondJob: Awaited<ReturnType<typeof seedSyncJob>>;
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
      email: `report-${sequence}@example.com`,
      organizationName: `Report Org ${sequence}`,
    });
    firstJob = await seedSyncJob(ctx, tenant, { name: 'CRM to ERP' });
    secondJob = await seedSyncJob(ctx, tenant, { name: 'Billing to warehouse' });
  });

  async function recordTimeout(jobId: string): Promise<void> {
    await ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: jobId,
      syncRunId: null,
      recordKey: null,
      issueType: 'network_error',
      severity: 'warning',
      errorCode: 'timeout',
      safeMessage: 'The destination did not answer in time.',
      retryable: true,
    });
  }

  it('reports the real job count and last-seen time for recurring errors', async () => {
    await recordTimeout(firstJob.job.id);
    await recordTimeout(secondJob.job.id);

    const seenAt = new Date(Date.now() - 2 * 86_400_000);
    await ctx.services.db
      .update(syncIssues)
      .set({ lastSeenAt: seenAt })
      .where(eq(syncIssues.organizationId, tenant.organization.id));

    const report = await ctx.services.reports.syncHealth(
      tenant.organization.id,
      resolveWindow(),
    );
    const entry = report.recurringErrors.find((row) => row.errorCode === 'timeout');

    expect(entry).toMatchObject({ count: 2, jobCount: 2, lastSeenAt: seenAt.toISOString() });
  });

  it('reports no success rate when nothing ran instead of a fake 100%', async () => {
    const report = await ctx.services.reports.syncHealth(
      tenant.organization.id,
      resolveWindow(),
    );
    expect(report.totals.runs).toBe(0);
    expect(report.totals.successRatePercent).toBeNull();
    expect(report.recurringErrors).toEqual([]);
  });
});
