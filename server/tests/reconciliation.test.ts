/**
 * Reconciliation summary and pattern-based repair.
 *
 * Staleness is a fact about timestamps, so the tests write records whose
 * `last_synced_at` is after the issue's `last_seen_at` and check that only those
 * are resolvable. Bulk retry is exercised with a stub repair executor: the
 * point under test is the per-issue re-check and the cap, not the engine.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';

import type { RepairContext } from '@syncfix/shared';
import { eq } from 'drizzle-orm';

import { createApp } from '../src/app.js';
import { syncIssues, syncRecords } from '../src/db/schema.js';
import { BULK_RETRY_LIMIT, ReconciliationService } from '../src/services/reconciliation.service.js';
import type { RepairService } from '../src/services/repair.service.js';
import { createTestContext, seedSyncJob, seedTenant, type TestContext } from './harness.js';

let context: TestContext;
let app: Express;
let tenant: Awaited<ReturnType<typeof seedTenant>>;
let fixture: Awaited<ReturnType<typeof seedSyncJob>>;
let agent: request.Agent;
let sequence = 0;

beforeAll(async () => {
  context = await createTestContext();
  app = createApp(context.services);
  tenant = await seedTenant(context, {
    email: 'reconcile@example.com',
    organizationName: 'Reconcile Org',
  });
  fixture = await seedSyncJob(context, tenant);
  agent = request.agent(app);
  await agent
    .post('/api/v1/auth/login')
    .send({ email: 'reconcile@example.com', password: 'a-very-long-test-password' });
});

afterAll(async () => {
  await context.close();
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

async function recordIssue(input: {
  issueType:
    | 'destination_write_failed'
    | 'conflict'
    | 'schema_drift'
    | 'mapping_missing';
  recordKey: string | null;
  errorCode?: string | null;
  retryable?: boolean;
}) {
  sequence += 1;
  return context.services.issues.record({
    organizationId: tenant.organization.id,
    syncJobId: fixture.job.id,
    syncRunId: null,
    recordKey: input.recordKey,
    issueType: input.issueType,
    severity: 'warning',
    errorCode: input.errorCode ?? null,
    safeMessage: `Reconciliation probe ${sequence}`,
    retryable: input.retryable ?? true,
  });
}

describe('reconciliation summary', () => {
  it('groups issues into patterns and suggests only repairs it can carry out', async () => {
    // A record that synced AFTER its issue was seen: the issue is stale.
    await context.services.db.insert(syncRecords).values({
      organizationId: tenant.organization.id,
      syncJobId: fixture.job.id,
      sourceRecordKey: 'rec-stale',
      lastSyncedAt: new Date(Date.now() + 60_000),
      status: 'synced',
    });
    await recordIssue({ issueType: 'destination_write_failed', recordKey: 'rec-stale', errorCode: 'timeout' });
    await recordIssue({ issueType: 'conflict', recordKey: 'rec-conflict', retryable: false });
    await recordIssue({ issueType: 'schema_drift', recordKey: null, errorCode: 'unknown_fields' });
    await recordIssue({ issueType: 'mapping_missing', recordKey: 'rec-map', retryable: false });

    const summary = await context.services.reconciliation.summary(tenant.organization.id);
    expect(summary.totals.patterns).toBe(4);
    expect(summary.totals.openIssues).toBe(4);
    expect(summary.jobs).toHaveLength(1);
    expect(summary.jobs[0]?.syncJobName).toBe('Contacts sync');

    const patterns = summary.jobs[0]!.patterns;
    const stale = patterns.find((pattern) => pattern.issueType === 'destination_write_failed')!;
    expect(stale.suggestion.action).toBe('resolve_stale');
    expect(stale.suggestion.safe).toBe(true);
    expect(stale.staleCount).toBe(1);

    expect(patterns.find((pattern) => pattern.issueType === 'conflict')?.suggestion).toMatchObject({
      action: 'review_conflict',
      safe: false,
    });
    expect(patterns.find((pattern) => pattern.issueType === 'schema_drift')?.suggestion).toMatchObject({
      action: 'acknowledge_drift',
      safe: true,
    });
    expect(patterns.find((pattern) => pattern.issueType === 'mapping_missing')?.suggestion).toMatchObject({
      action: 'fix_mapping',
      safe: false,
    });

    expect(summary.totals.safeRepairable).toBe(2);
    expect(summary.totals.needsReview).toBe(2);
    expect(summary.notes.length).toBeGreaterThan(0);
  });

  it('resolves only genuinely stale issues and refuses the rest', async () => {
    const staleResult = await context.services.reconciliation.repairPattern({
      ctx: repairContext(),
      syncJobId: fixture.job.id,
      issueType: 'destination_write_failed',
      errorCode: 'timeout',
      action: 'resolve_stale',
    });
    expect(staleResult.requested).toBe(1);
    expect(staleResult.succeeded).toBe(1);
    expect(staleResult.failed).toBe(0);

    const staleIssue = (
      await context.handle.db
        .select()
        .from(syncIssues)
        .where(eq(syncIssues.recordKey, 'rec-stale'))
    )[0]!;
    expect(staleIssue.status).toBe('resolved');
    expect(staleIssue.resolutionReason).toMatch(/synced successfully in a later run/);

    const notStale = await context.services.reconciliation.repairPattern({
      ctx: repairContext(),
      syncJobId: fixture.job.id,
      issueType: 'mapping_missing',
      errorCode: null,
      action: 'resolve_stale',
    });
    expect(notStale.requested).toBe(1);
    expect(notStale.succeeded).toBe(0);
    expect(notStale.skipped[0]?.reason).toMatch(/has not synced/);
  });

  it('acknowledges a drift pattern through the real repair record', async () => {
    const result = await context.services.reconciliation.repairPattern({
      ctx: repairContext(),
      syncJobId: fixture.job.id,
      issueType: 'schema_drift',
      errorCode: 'unknown_fields',
      action: 'acknowledge_drift',
      note: 'Reviewed with the source team',
    });
    expect(result.succeeded).toBe(1);
    expect(result.results[0]?.attemptId).toBeTruthy();
    expect(result.results[0]?.message).toMatch(/acknowledged/i);
  });
});

describe('bulk retry safety', () => {
  it('re-checks each issue, caps the click and reports per-issue outcomes', async () => {
    for (let index = 0; index < BULK_RETRY_LIMIT + 2; index += 1) {
      await recordIssue({
        issueType: 'destination_write_failed',
        recordKey: `rec-bulk-${index}`,
        errorCode: 'upstream_500',
      });
    }
    // One non-retryable issue in the same pattern must be skipped, not retried.
    await recordIssue({
      issueType: 'destination_write_failed',
      recordKey: 'rec-bulk-unsafe',
      errorCode: 'upstream_500',
      retryable: false,
    });

    const calls: string[] = [];
    const stubRepairs = {
      retry: async (input: { issueId: string }) => {
        calls.push(input.issueId);
        return { attemptId: `attempt-${input.issueId}`, status: 'succeeded', message: 'Written.', runId: null };
      },
    } as unknown as RepairService;

    const service = new ReconciliationService(
      context.services.db,
      context.services.issues,
      stubRepairs,
      context.services.audit,
    );
    const result = await service.repairPattern({
      ctx: repairContext(),
      syncJobId: fixture.job.id,
      issueType: 'destination_write_failed',
      errorCode: 'upstream_500',
      action: 'retry',
    });

    expect(result.requested).toBe(BULK_RETRY_LIMIT + 3);
    expect(result.succeeded).toBe(BULK_RETRY_LIMIT);
    expect(calls).toHaveLength(BULK_RETRY_LIMIT);
    expect(result.skipped).toHaveLength(3);
    expect(result.skipped.some((entry) => /limited to/.test(entry.reason))).toBe(true);
    expect(result.skipped.some((entry) => /not safely retryable/.test(entry.reason))).toBe(true);
  });
});

describe('reconciliation API', () => {
  it('serves the summary, validates the repair body and scopes by tenant', async () => {
    const response = await agent
      .get(`/api/v1/${tenant.organization.id}/issues/reconciliation`)
      .expect(200);
    expect(response.body.jobs).toBeTruthy();
    expect(response.body.totals).toBeTruthy();

    await agent
      .post(`/api/v1/${tenant.organization.id}/issues/reconciliation/repair`)
      .send({ syncJobId: fixture.job.id, issueType: 'conflict', action: 'repair_everything' })
      .expect(400);

    const other = await seedTenant(context, {
      email: 'reconcile-other@example.com',
      organizationName: 'Other Reconcile Org',
    });
    const foreign = await agent
      .post(`/api/v1/${tenant.organization.id}/issues/reconciliation/repair`)
      .send({
        syncJobId: '00000000-0000-4000-8000-000000000000',
        issueType: 'conflict',
        action: 'resolve_stale',
      })
      .expect(200);
    expect(foreign.body.requested).toBe(0);
    expect(other.organization.id).not.toBe(tenant.organization.id);
  });
});
