/**
 * Reconciliation: open issues grouped into patterns, with a suggested repair
 * and a one-click action for the patterns that are safe to repair.
 *
 * Every action is re-checked on the server; this screen only presents what the
 * server returned and never assumes a repair worked.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import type { IssueType } from '@syncfix/shared';
import { ISSUE_TYPE_LABELS } from '@syncfix/shared';

import { Page } from '../components/Page';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  StatTile,
} from '../components/ui';
import { messageOf } from '../lib/errors';
import { relativeTime } from '../lib/format';
import { useOrgApi } from '../lib/orgApi';
import { usePermission } from '../lib/session';

type SuggestedAction =
  | 'retry'
  | 'replay'
  | 'resolve_stale'
  | 'acknowledge_drift'
  | 'review_conflict'
  | 'fix_mapping'
  | 'fix_connection'
  | 'manual';

interface Pattern {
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
  suggestion: { action: SuggestedAction; safe: boolean; label: string; rationale: string };
  issues: Array<{
    id: string;
    recordKey: string | null;
    severity: string;
    status: string;
    attemptCount: number;
    retryable: boolean;
    recordStatus: string | null;
    recordSyncedAfterIssue: boolean;
  }>;
}

interface Summary {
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
    patterns: Pattern[];
  }>;
  notes: string[];
}

interface RepairOutcome {
  action: string;
  requested: number;
  succeeded: number;
  failed: number;
  skipped: Array<{ issueId: string; reason: string }>;
  results: Array<{ issueId: string; status: string; message: string; attemptId?: string }>;
}

const REPAIRABLE: Record<string, 'retry' | 'replay' | 'resolve_stale' | 'acknowledge_drift' | null> = {
  retry: 'retry',
  replay: 'replay',
  resolve_stale: 'resolve_stale',
  acknowledge_drift: 'acknowledge_drift',
  review_conflict: null,
  fix_mapping: null,
  fix_connection: null,
  manual: null,
};

export function ReconciliationPage() {
  const api = useOrgApi();
  const { organizationId } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const canRepair = usePermission('issue.repair');
  const [lastOutcome, setLastOutcome] = useState<RepairOutcome | null>(null);

  const summary = useQuery({
    queryKey: ['reconciliation'],
    queryFn: () => api.get<Summary>('/issues/reconciliation'),
  });

  const repair = useMutation({
    mutationFn: (input: {
      syncJobId: string;
      issueType: string;
      errorCode: string | null;
      action: 'retry' | 'replay' | 'resolve_stale' | 'acknowledge_drift';
    }) => api.post<RepairOutcome>('/issues/reconciliation/repair', input),
    onSuccess: (outcome) => {
      setLastOutcome(outcome);
      toast.success(`Repair finished: ${outcome.succeeded} fixed, ${outcome.failed} failed, ${outcome.skipped.length} skipped.`);
      void queryClient.invalidateQueries();
    },
    onError: (error) => toast.error(messageOf(error)),
  });

  const data = summary.data;

  return (
    <Page
      title="Reconciliation"
      description="Open issues grouped into patterns, with the repair each pattern deserves. A pattern is only marked safe when the server can carry the repair out without a human decision."
    >
      {summary.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-20" />
          ))}
        </div>
      ) : summary.isError || !data ? (
        <ErrorState message="The reconciliation summary could not be loaded." onRetry={() => void summary.refetch()} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Open issues" value={data.totals.openIssues + data.totals.retryingIssues} hint={`${data.totals.patterns} pattern(s)`} />
            <StatTile label="Safe to repair" value={data.totals.safeRepairable} tone="success" hint="The server can carry these out" />
            <StatTile label="Needs review" value={data.totals.needsReview} tone="danger" hint="A human decision is required" />
            <StatTile label="Stale resolvable" value={data.totals.staleResolvable} hint="Record synced after the issue" />
          </div>

          {lastOutcome ? (
            <Card title="Last repair result" description={`${lastOutcome.action} · requested ${lastOutcome.requested}`}>
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge tone="success">{lastOutcome.succeeded} succeeded</Badge>
                <Badge tone={lastOutcome.failed > 0 ? 'danger' : 'neutral'}>{lastOutcome.failed} failed</Badge>
                <Badge tone="neutral">{lastOutcome.skipped.length} skipped</Badge>
              </div>
              {lastOutcome.results.length > 0 ? (
                <ul className="mt-3 space-y-1 text-sm text-ink-muted">
                  {lastOutcome.results.map((result) => (
                    <li key={result.issueId}>
                      <span className={result.status === 'succeeded' ? 'text-success' : 'text-danger'}>
                        {result.status}
                      </span>{' '}
                      {result.message}
                    </li>
                  ))}
                </ul>
              ) : null}
              {lastOutcome.skipped.length > 0 ? (
                <ul className="mt-2 space-y-1 text-xs text-ink-subtle">
                  {lastOutcome.skipped.map((skip) => (
                    <li key={skip.issueId}>Skipped: {skip.reason}</li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}

          {data.jobs.length === 0 ? (
            <Card>
              <EmptyState
                title="Nothing open"
                description="There are no unresolved issues, so there is nothing to reconcile."
              />
            </Card>
          ) : (
            data.jobs.map((job) => (
              <Card
                key={job.syncJobId}
                title={job.syncJobName}
                description={`${job.openIssues} open issue(s) · ${job.safeRepairable} safe · ${job.needsReview} need review`}
                actions={
                  job.lastRun ? (
                    <span className="text-xs text-ink-muted">
                      Last run {job.lastRun.status} · {job.lastRun.failedCount} failed ·{' '}
                      {job.lastRun.finishedAt ? relativeTime(job.lastRun.finishedAt) : 'in progress'}
                    </span>
                  ) : (
                    <span className="text-xs text-ink-subtle">No run recorded</span>
                  )
                }
                bodyClassName="p-0"
              >
                <ul>
                  {job.patterns.map((pattern) => {
                    const repairAction = pattern.suggestion.safe
                      ? REPAIRABLE[pattern.suggestion.action] ?? null
                      : null;
                    return (
                      <li key={pattern.key} className="border-b border-line px-4 py-3 last:border-0">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-ink">
                              {ISSUE_TYPE_LABELS[pattern.issueType as IssueType] ?? pattern.issueType}
                              {pattern.errorCode ? (
                                <code className="ml-2 rounded bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-muted">
                                  {pattern.errorCode}
                                </code>
                              ) : null}
                            </p>
                            <p className="mt-0.5 text-xs text-ink-subtle">
                              {pattern.count} issue(s) · {pattern.recordsAffected} record(s) · oldest{' '}
                              {relativeTime(pattern.oldestFirstSeenAt)} · newest{' '}
                              {relativeTime(pattern.newestLastSeenAt)}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={pattern.suggestion.safe ? 'success' : 'warning'}>
                              {pattern.suggestion.safe ? 'Safe repair' : 'Needs review'}
                            </Badge>
                            {repairAction ? (
                              <Button
                                size="sm"
                                variant={repairAction === 'resolve_stale' ? 'secondary' : 'primary'}
                                disabled={!canRepair || repair.isPending}
                                loading={repair.isPending}
                                onClick={() =>
                                  repair.mutate({
                                    syncJobId: pattern.syncJobId,
                                    issueType: pattern.issueType,
                                    errorCode: pattern.errorCode,
                                    action: repairAction,
                                  })
                                }
                              >
                                {repairAction === 'resolve_stale'
                                  ? `Resolve ${pattern.staleCount} stale`
                                  : repairAction === 'acknowledge_drift'
                                    ? 'Acknowledge drift'
                                    : repairAction === 'replay'
                                      ? 'Replay from source'
                                      : 'Retry writes'}
                              </Button>
                            ) : (
                              <Link
                                to={`/${organizationId}/issues`}
                                className="text-sm font-medium"
                              >
                                Open the issue queue
                              </Link>
                            )}
                          </div>
                        </div>
                        <p className="mt-1 text-sm text-ink-muted">
                          <strong className="font-medium text-ink">{pattern.suggestion.label}</strong>{' '}
                          {pattern.suggestion.rationale}
                        </p>
                        <details className="mt-1 text-xs text-ink-subtle">
                          <summary className="cursor-pointer">
                            {pattern.issues.length} issue(s) in this pattern
                          </summary>
                          <ul className="mt-1 space-y-0.5">
                            {pattern.issues.map((issue) => (
                              <li key={issue.id}>
                                {issue.recordKey ?? 'no record key'} · {issue.severity} · {issue.status} · seen{' '}
                                {issue.attemptCount}×{' '}
                                {issue.recordSyncedAfterIssue ? '· record synced later' : ''}
                                {issue.retryable ? '' : ' · not retryable'}
                              </li>
                            ))}
                          </ul>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            ))
          )}

          <Card title="How this page decides">
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
              {data.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </Page>
  );
}
