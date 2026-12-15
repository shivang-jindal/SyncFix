/**
 * Conflict resolution workspace.
 *
 * A conflict is only closed by an explicit decision. Accepting the source must
 * force the idempotent write even when the stored hash already matches (that is
 * the whole point of the repair), and keeping the destination must write
 * nothing while leaving the record in a state that does not immediately
 * re-open the same conflict.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RepairContext } from '@syncfix/shared';

import { syncRecords } from '../src/db/schema.js';
import { createLogger } from '../src/logger.js';
import { RepairService } from '../src/services/repair.service.js';
import {
  decideConflictAction,
  type RunEngine,
  type RunOutcome,
} from '../src/services/run-engine.service.js';
import { createTestContext, seedSyncJob, seedTenant } from './harness.js';

describe('decideConflictAction', () => {
  const base = {
    policy: 'manual_review' as const,
    sourceUpdatedAt: null,
    destinationVersion: null,
    sourceVersion: null,
    hashChanged: true,
  };

  it('lets an explicit source override write even when the hash did not change', () => {
    expect(decideConflictAction({ ...base, hashChanged: false, override: 'source_wins' })).toBe(
      'write',
    );
  });

  it('lets an explicit destination override skip even when the source changed', () => {
    expect(decideConflictAction({ ...base, override: 'destination_wins' })).toBe('skip');
  });

  it('holds for manual review without an override', () => {
    expect(decideConflictAction(base)).toBe('manual_review');
  });

  it('skips an unchanged payload before consulting the policy', () => {
    expect(decideConflictAction({ ...base, hashChanged: false, policy: 'source_wins' })).toBe(
      'skip',
    );
  });
});

describe('Conflict resolution', () => {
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
      email: `conflict-${sequence}@example.com`,
      organizationName: `Conflict Org ${sequence}`,
    });
    fixture = await seedSyncJob(ctx, tenant, { conflictPolicy: 'manual_review' });
    await ctx.services.db.insert(syncRecords).values({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      sourceRecordKey: 'rec-1',
      destinationRecordKey: 'dest-1',
      lastHash: 'hash-at-conflict-time',
      lastSyncedAt: new Date(),
      status: 'conflict',
    });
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

  async function recordConflict(): Promise<string> {
    return ctx.services.issues.record({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      syncRunId: null,
      recordKey: 'rec-1',
      issueType: 'conflict',
      severity: 'warning',
      errorCode: 'conflict_manual_review',
      safeMessage: 'Both sides changed.',
      redactedPayload: { sourceHashChanged: true },
      retryable: false,
    });
  }

  function repairsWith(engine: { execute: ReturnType<typeof vi.fn> }) {
    return new RepairService({
      db: ctx.services.db,
      audit: ctx.services.audit,
      issues: ctx.services.issues,
      jobs: ctx.services.syncJobs,
      engine: engine as unknown as RunEngine,
      logger: createLogger({ level: 'silent', isProduction: false, name: 'test' }),
    });
  }

  function successfulEngine(outcome: Partial<RunOutcome> = {}) {
    return {
      execute: vi.fn(async () => ({
        runId: 'run-fake',
        status: 'succeeded' as const,
        counts: { fetched: 1, created: 0, updated: 1, skipped: 0, failed: 0 },
        errorCode: null,
        safeMessage: null,
        notes: [],
        ...outcome,
      })),
    };
  }

  it('keeps the destination without calling the engine', async () => {
    const issueId = await recordConflict();
    const engine = successfulEngine();
    const repairs = repairsWith(engine);

    const result = await repairs.resolveConflict({
      ctx: repairContext(),
      issueId,
      decision: 'keep_destination',
      note: 'Destination is authoritative for this field',
    });

    expect(result).toMatchObject({
      status: 'succeeded',
      decision: 'keep_destination',
      wroteToDestination: false,
    });
    expect(engine.execute).not.toHaveBeenCalled();

    const detail = await ctx.services.issues.detail(tenant.organization.id, issueId);
    expect(detail.status).toBe('resolved');
    expect(detail.resolutionReason).toContain('authoritative');

    const records = (
      await ctx.services.db.select().from(syncRecords)
    ).filter((row) => row.syncJobId === fixture.job.id);
    expect(records[0]?.status).toBe('skipped');

    const activity = await repairs.activity(tenant.organization.id, {
      page: 1,
      pageSize: 10,
      action: 'resolve',
      status: 'succeeded',
    });
    expect(activity.items[0]?.resultSummary).toMatchObject({ decision: 'keep_destination' });
  });

  it('accepts the source by forcing a source-wins single-record repair', async () => {
    const issueId = await recordConflict();
    const engine = successfulEngine();
    const repairs = repairsWith(engine);

    const result = await repairs.resolveConflict({
      ctx: repairContext(),
      issueId,
      decision: 'accept_source',
    });

    expect(result).toMatchObject({
      status: 'succeeded',
      decision: 'accept_source',
      wroteToDestination: true,
      runId: 'run-fake',
    });
    expect(engine.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: 'repair',
        dryRun: false,
        onlyRecordKey: 'rec-1',
        conflictOverride: 'source_wins',
      }),
    );

    const detail = await ctx.services.issues.detail(tenant.organization.id, issueId);
    expect(detail.status).toBe('resolved');
  });

  it('keeps the conflict open when the accepted write fails', async () => {
    const issueId = await recordConflict();
    const engine = successfulEngine({
      status: 'partial',
      counts: { fetched: 1, created: 0, updated: 0, skipped: 0, failed: 1 },
      errorCode: 'destination_error',
      safeMessage: 'The destination rejected the write.',
    });
    const repairs = repairsWith(engine);

    const result = await repairs.resolveConflict({
      ctx: repairContext(),
      issueId,
      decision: 'accept_source',
    });

    expect(result.status).toBe('failed');
    expect(result.wroteToDestination).toBe(false);

    const detail = await ctx.services.issues.detail(tenant.organization.id, issueId);
    expect(detail.status).toBe('open');
  });

  it('refuses to settle an issue that is not a conflict', async () => {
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
    const repairs = repairsWith(successfulEngine());

    await expect(
      repairs.resolveConflict({ ctx: repairContext(), issueId, decision: 'keep_destination' }),
    ).rejects.toThrow(/conflict/i);
  });
});
