/**
 * Reconciliation summary and pattern-based safe repair.
 *
 * Open issues are grouped by (job, issue type, error code) into patterns. Each
 * pattern gets a suggestion derived from stored facts only - whether the record
 * has since synced, whether every issue is retryable, whether a drift issue
 * needs acknowledgement - and a bulk action that re-checks every issue before
 * touching it. Nothing is ever resolved because it "looks" fixed: a stale
 * resolve requires the record to have synced AFTER the issue was last seen.
 */

import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

import type { RepairContext } from '@syncfix/shared';

import type { AppDatabase } from '../db/client.js';
import { syncIssues, syncJobs, syncRecords, syncRuns } from '../db/schema.js';
import type { AuditService } from './audit.service.js';
import type { IssueService } from './issue.service.js';
import type { RepairService } from './repair.service.js';

export type SuggestedAction =
  | 'retry'
  | 'replay'
  | 'resolve_stale'
  | 'acknowledge_drift'
  | 'review_conflict'
  | 'fix_mapping'
  | 'fix_connection'
  | 'manual';

export interface ReconciliationIssueRef {
  id: string;
  recordKey: string | null;
  severity: string;
  status: string;
  attemptCount: number;
  retryable: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  recordStatus: string | null;
  recordSyncedAfterIssue: boolean;
}

export interface ReconciliationPattern {
  key: string;
  syncJobId: string;
  syncJobName: string;
  issueType: string;
  errorCode: string | null;
  count: number;
  severityMix: Record<string, number>;
  oldestFirstSeenAt: string;
  newestLastSeenAt: string;
  retryableCount: number;
  staleCount: number;
  recordsAffected: number;
  suggestion: {
    action: SuggestedAction;
    safe: boolean;
    label: string;
    rationale: string;
  };
  issues: ReconciliationIssueRef[];
}

export interface ReconciliationSummary {
  asOf: string;
  totals: {
    openIssues: number;
    retryingIssues: number;
    needsReview: number;
    safeRepairable: number;
    staleResolvable: number;
    patterns: number;
  };
  jobs: Array<{
    syncJobId: string;
    syncJobName: string;
    openIssues: number;
    needsReview: number;
    safeRepairable: number;
    lastRun: { id: string; status: string; finishedAt: string | null; failedCount: number } | null;
    patterns: ReconciliationPattern[];
  }>;
  notes: string[];
}

export type BulkRepairAction = 'retry' | 'replay' | 'resolve_stale' | 'acknowledge_drift';

export interface BulkRepairResult {
  action: BulkRepairAction;
  requested: number;
  succeeded: number;
  failed: number;
  skipped: Array<{ issueId: string; reason: string }>;
  results: Array<{ issueId: string; status: string; message: string; attemptId?: string }>;
}

/** Maximum retries a single click may trigger; each retry runs the engine. */
export const BULK_RETRY_LIMIT = 5;

export class ReconciliationService {
  constructor(
    private readonly db: AppDatabase,
    private readonly issues: IssueService,
    private readonly repairs: RepairService,
    private readonly audit: AuditService,
  ) {}

  async summary(organizationId: string): Promise<ReconciliationSummary> {
    const rows = await this.db
      .select({
        issue: syncIssues,
        jobName: syncJobs.name,
        recordStatus: syncRecords.status,
        recordLastSyncedAt: syncRecords.lastSyncedAt,
      })
      .from(syncIssues)
      .innerJoin(syncJobs, eq(syncJobs.id, syncIssues.syncJobId))
      .leftJoin(
        syncRecords,
        and(
          eq(syncRecords.syncJobId, syncIssues.syncJobId),
          eq(syncRecords.sourceRecordKey, syncIssues.recordKey),
        ),
      )
      .where(
        and(
          eq(syncIssues.organizationId, organizationId),
          inArray(syncIssues.status, ['open', 'retrying']),
        ),
      )
      .orderBy(desc(syncIssues.lastSeenAt));

    const jobIds = [...new Set(rows.map((row) => row.issue.syncJobId))];
    const lastRuns = new Map<string, { id: string; status: string; finishedAt: string | null; failedCount: number }>();
    if (jobIds.length > 0) {
      const runRows = await this.db
        .select({
          id: syncRuns.id,
          syncJobId: syncRuns.syncJobId,
          status: syncRuns.status,
          finishedAt: syncRuns.finishedAt,
          failedCount: syncRuns.failedCount,
        })
        .from(syncRuns)
        .where(and(eq(syncRuns.organizationId, organizationId), inArray(syncRuns.syncJobId, jobIds)))
        .orderBy(desc(syncRuns.startedAt));
      for (const run of runRows) {
        if (lastRuns.has(run.syncJobId)) continue;
        lastRuns.set(run.syncJobId, {
          id: run.id,
          status: run.status,
          finishedAt: run.finishedAt?.toISOString() ?? null,
          failedCount: run.failedCount,
        });
      }
    }

    const patterns = new Map<string, ReconciliationPattern>();
    for (const row of rows) {
      const recordSyncedAfterIssue = Boolean(
        row.recordLastSyncedAt && row.recordLastSyncedAt > row.issue.lastSeenAt,
      );
      const key = `${row.issue.syncJobId}|${row.issue.issueType}|${row.issue.errorCode ?? ''}`;
      const existing = patterns.get(key);
      const ref: ReconciliationIssueRef = {
        id: row.issue.id,
        recordKey: row.issue.recordKey,
        severity: row.issue.severity,
        status: row.issue.status,
        attemptCount: row.issue.attemptCount,
        retryable: row.issue.retryable,
        firstSeenAt: row.issue.firstSeenAt.toISOString(),
        lastSeenAt: row.issue.lastSeenAt.toISOString(),
        recordStatus: row.recordStatus,
        recordSyncedAfterIssue,
      };
      if (!existing) {
        patterns.set(key, {
          key,
          syncJobId: row.issue.syncJobId,
          syncJobName: row.jobName,
          issueType: row.issue.issueType,
          errorCode: row.issue.errorCode,
          count: 1,
          severityMix: { [row.issue.severity]: 1 },
          oldestFirstSeenAt: ref.firstSeenAt,
          newestLastSeenAt: ref.lastSeenAt,
          retryableCount: row.issue.retryable ? 1 : 0,
          staleCount: recordSyncedAfterIssue ? 1 : 0,
          recordsAffected: row.issue.recordKey ? 1 : 0,
          suggestion: { action: 'manual', safe: false, label: '', rationale: '' },
          issues: [ref],
        });
        continue;
      }
      existing.count += 1;
      existing.severityMix[row.issue.severity] = (existing.severityMix[row.issue.severity] ?? 0) + 1;
      if (ref.firstSeenAt < existing.oldestFirstSeenAt) existing.oldestFirstSeenAt = ref.firstSeenAt;
      if (ref.lastSeenAt > existing.newestLastSeenAt) existing.newestLastSeenAt = ref.lastSeenAt;
      if (row.issue.retryable) existing.retryableCount += 1;
      if (recordSyncedAfterIssue) existing.staleCount += 1;
      if (row.issue.recordKey && !existing.issues.some((issue) => issue.recordKey === row.issue.recordKey)) {
        existing.recordsAffected += 1;
      }
      existing.issues.push(ref);
    }

    for (const pattern of patterns.values()) {
      pattern.suggestion = suggestRepair(pattern);
    }

    const jobs = new Map<string, ReconciliationSummary['jobs'][number]>();
    for (const pattern of patterns.values()) {
      const job = jobs.get(pattern.syncJobId) ?? {
        syncJobId: pattern.syncJobId,
        syncJobName: pattern.syncJobName,
        openIssues: 0,
        needsReview: 0,
        safeRepairable: 0,
        lastRun: lastRuns.get(pattern.syncJobId) ?? null,
        patterns: [],
      };
      job.openIssues += pattern.count;
      job.patterns.push(pattern);
      if (pattern.suggestion.safe) job.safeRepairable += pattern.count;
      else job.needsReview += pattern.count;
      jobs.set(pattern.syncJobId, job);
    }

    const allPatterns = [...patterns.values()];
    return {
      asOf: new Date().toISOString(),
      totals: {
        openIssues: rows.filter((row) => row.issue.status === 'open').length,
        retryingIssues: rows.filter((row) => row.issue.status === 'retrying').length,
        needsReview: allPatterns.filter((pattern) => !pattern.suggestion.safe).reduce((sum, pattern) => sum + pattern.count, 0),
        safeRepairable: allPatterns.filter((pattern) => pattern.suggestion.safe).reduce((sum, pattern) => sum + pattern.count, 0),
        staleResolvable: allPatterns.reduce((sum, pattern) => sum + pattern.staleCount, 0),
        patterns: allPatterns.length,
      },
      jobs: [...jobs.values()].sort(
        (a, b) => b.openIssues - a.openIssues || a.syncJobName.localeCompare(b.syncJobName),
      ),
      notes: [
        'A pattern groups open issues by job, issue type and error code. The suggestion is a recommendation, not an automatic change.',
        'A "stale" issue means the record synced AFTER the issue was last seen. Resolving it is only offered in that case.',
        'Bulk retry re-runs the sync engine for each issue and is limited to 5 issues per click. Every attempt is recorded individually.',
        'A conflict always needs a human decision, so it is never bulk-repaired.',
      ],
    };
  }

  async repairPattern(input: {
    ctx: RepairContext;
    syncJobId: string;
    issueType: string;
    errorCode: string | null;
    action: BulkRepairAction;
    note?: string;
  }): Promise<BulkRepairResult> {
    const rows = await this.db
      .select({
        issue: syncIssues,
        recordStatus: syncRecords.status,
        recordLastSyncedAt: syncRecords.lastSyncedAt,
      })
      .from(syncIssues)
      .leftJoin(
        syncRecords,
        and(
          eq(syncRecords.syncJobId, syncIssues.syncJobId),
          eq(syncRecords.sourceRecordKey, syncIssues.recordKey),
        ),
      )
      .where(
        and(
          eq(syncIssues.organizationId, input.ctx.organizationId),
          eq(syncIssues.syncJobId, input.syncJobId),
          eq(syncIssues.issueType, input.issueType),
          input.errorCode === null
            ? isNull(syncIssues.errorCode)
            : eq(syncIssues.errorCode, input.errorCode),
          inArray(syncIssues.status, ['open', 'retrying']),
        ),
      );

    const result: BulkRepairResult = {
      action: input.action,
      requested: rows.length,
      succeeded: 0,
      failed: 0,
      skipped: [],
      results: [],
    };

    let retries = 0;
    for (const row of rows) {
      const issue = row.issue;

      if (input.action === 'resolve_stale') {
        const stale = Boolean(row.recordLastSyncedAt && row.recordLastSyncedAt > issue.lastSeenAt);
        if (!stale) {
          result.skipped.push({ issueId: issue.id, reason: 'The record has not synced since this issue was seen.' });
          continue;
        }
        await this.issues.markResolved({
          organizationId: input.ctx.organizationId,
          issueId: issue.id,
          actorUserId: input.ctx.actorUserId,
          reason: 'The record synced successfully in a later run, so the issue is stale.',
          requestId: input.ctx.requestId,
        });
        result.succeeded += 1;
        result.results.push({
          issueId: issue.id,
          status: 'succeeded',
          message: 'Resolved as stale: the record synced after the issue was last seen.',
        });
        continue;
      }

      if (input.action === 'acknowledge_drift') {
        if (issue.issueType !== 'schema_drift') {
          result.skipped.push({ issueId: issue.id, reason: 'Only schema drift issues can be acknowledged.' });
          continue;
        }
        const outcome = await this.repairs.acknowledgeDrift({
          ctx: input.ctx,
          issueId: issue.id,
          ...(input.note ? { note: input.note } : {}),
        });
        result[outcome.status === 'succeeded' ? 'succeeded' : 'failed'] += 1;
        result.results.push({
          issueId: issue.id,
          status: outcome.status,
          message: outcome.message,
          attemptId: outcome.attemptId,
        });
        continue;
      }

      // retry / replay. A specific refusal is reported before the cap, so an
      // unsafe issue is never hidden behind "limit reached".
      if (!issue.retryable || !issue.recordKey) {
        result.skipped.push({
          issueId: issue.id,
          reason: issue.retryable
            ? 'The issue is not attached to a single record.'
            : 'The destination write is not safely retryable.',
        });
        continue;
      }
      if (retries >= BULK_RETRY_LIMIT) {
        result.skipped.push({
          issueId: issue.id,
          reason: `Bulk retry is limited to ${BULK_RETRY_LIMIT} issues per click. Retry the rest from the issue list.`,
        });
        continue;
      }
      retries += 1;
      const outcome = await this.repairs.retry({
        ctx: input.ctx,
        issueId: issue.id,
        replayFromSource: input.action === 'replay',
      });
      result[outcome.status === 'succeeded' ? 'succeeded' : 'failed'] += 1;
      result.results.push({
        issueId: issue.id,
        status: outcome.status,
        message: outcome.message,
        attemptId: outcome.attemptId,
      });
    }

    await this.audit.record({
      organizationId: input.ctx.organizationId,
      actorUserId: input.ctx.actorUserId,
      action: 'reconciliation.bulk_repair',
      entityType: 'sync_job',
      entityId: input.syncJobId,
      metadata: {
        action: input.action,
        issueType: input.issueType,
        errorCode: input.errorCode,
        requested: result.requested,
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: result.skipped.length,
      },
      requestId: input.ctx.requestId,
      ipAddress: input.ctx.ipAddress,
    });

    return result;
  }
}

/**
 * Pattern-level repair suggestion.
 *
 * Only actions the system can actually carry out safely are marked `safe`:
 * acknowledging reviewed drift, resolving issues whose record has since
 * synced, and retrying idempotent writes. Conflicts and mapping problems are
 * always sent to a person.
 */
export function suggestRepair(pattern: {
  issueType: string;
  count: number;
  retryableCount: number;
  staleCount: number;
  issues: Array<{ recordKey: string | null; attemptCount: number }>;
}): ReconciliationPattern['suggestion'] {
  if (pattern.issueType === 'schema_drift') {
    return {
      action: 'acknowledge_drift',
      safe: true,
      label: 'Acknowledge reviewed drift',
      rationale: 'Drift is a source change. Acknowledging closes the finding; new unknown fields open a fresh issue.',
    };
  }
  if (pattern.issueType === 'conflict') {
    return {
      action: 'review_conflict',
      safe: false,
      label: 'Review each conflict',
      rationale: 'A conflict needs an explicit accept-source or keep-destination decision per record.',
    };
  }
  if (['mapping_missing', 'transform_failed', 'validation_failed'].includes(pattern.issueType)) {
    return {
      action: 'fix_mapping',
      safe: false,
      label: 'Fix the field mapping',
      rationale: 'The same record shape fails every time. Repairing it needs a mapping change, not a retry.',
    };
  }
  if (pattern.issueType === 'source_auth_failed' || pattern.issueType === 'destination_auth_failed') {
    return {
      action: 'fix_connection',
      safe: false,
      label: 'Fix the connection credential',
      rationale: 'A dead credential fails every retry. Rotate it and test the connection first.',
    };
  }
  if (pattern.staleCount === pattern.count) {
    return {
      action: 'resolve_stale',
      safe: true,
      label: 'Resolve stale issues',
      rationale: 'Every record in this pattern synced after its issue was last seen.',
    };
  }
  const repeated = pattern.issues.some((issue) => issue.attemptCount >= 2);
  if (pattern.retryableCount === pattern.count && pattern.issues.every((issue) => issue.recordKey)) {
    return repeated
      ? {
          action: 'replay',
          safe: true,
          label: 'Replay from source',
          rationale: 'The same records failed more than once; replaying fetches the current source value instead of retrying a stale payload.',
        }
      : {
          action: 'retry',
          safe: true,
          label: 'Retry idempotent writes',
          rationale: 'Every issue is retryable and attached to one record.',
        };
  }
  return {
    action: 'manual',
    safe: false,
    label: 'Repair manually',
    rationale: 'At least one issue is not safely retryable. Inspect it before changing anything.',
  };
}
