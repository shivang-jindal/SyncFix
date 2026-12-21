import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type {
  ConflictDecision,
  ConflictResolutionResult,
  IssueDetail,
  IssueListItem,
  Paginated,
  RepairActivityItem,
  SchemaDriftEntry,
} from '@syncfix/shared';
import {
  DESTRUCTIVE_REPAIR_PHRASE,
  ISSUE_SEVERITIES,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  ISSUE_TYPE_LABELS,
} from '@syncfix/shared';

import { Modal } from '../components/Modal';
import { Page } from '../components/Page';
import { StatusBadge, humanizeStatus } from '../components/StatusBadge';
import { useToast } from '../components/Toast';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  Input,
  Select,
  StatTile,
  TableSkeleton,
  Tabs,
  Textarea,
} from '../components/ui';
import { apiDownload } from '../lib/api';
import { formatDateTime, formatNumber, relativeTime } from '../lib/format';
import { messageOf } from '../lib/errors';
import { useOrgApi } from '../lib/orgApi';

interface RepairResult {
  attemptId: string;
  status: string;
  message: string;
  runId: string | null;
}

const ISSUE_TABS = [
  { key: 'queue', label: 'Issue queue' },
  { key: 'drift', label: 'Schema drift' },
  { key: 'activity', label: 'Repair activity' },
] as const;
type IssueTab = (typeof ISSUE_TABS)[number]['key'];

const ACTIVITY_ACTIONS = ['all', 'retry', 'skip', 'resolve'] as const;
const ACTIVITY_STATUSES = ['all', 'started', 'succeeded', 'failed', 'rejected'] as const;
const ACTIVITY_PAGE_SIZE = 20;

/** Reads a repair attempt's stored outcome without dumping raw JSON at people. */
function summaryText(entry: RepairActivityItem): string {
  const summary = entry.resultSummary ?? {};
  const parts = Object.entries(summary)
    .filter(([, value]) => value !== null && value !== undefined && typeof value !== 'object')
    .map(([key, value]) => `${key}: ${String(value)}`);
  if (parts.length > 0) return parts.join(' · ');
  return entry.safeMessage ?? entry.errorCode ?? 'No outcome recorded';
}

export function IssuesPage() {
  const api = useOrgApi();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [tab, setTab] = useState<IssueTab>('queue');
  const [status, setStatus] = useState('open');
  const [severity, setSeverity] = useState('all');
  const [issueType, setIssueType] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState<'retry' | 'skip' | 'resolve' | null>(null);
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [replayFromSource, setReplayFromSource] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Schema drift view
  const [driftStatus, setDriftStatus] = useState<'open' | 'all'>('open');
  const [ackTarget, setAckTarget] = useState<string | null>(null);
  const [ackNote, setAckNote] = useState('');

  // Repair activity view
  const [activityAction, setActivityAction] = useState<string>('all');
  const [activityStatus, setActivityStatus] = useState<string>('all');
  const [activityPage, setActivityPage] = useState(1);

  // Conflict resolution panel
  const [conflictDecision, setConflictDecision] = useState<ConflictDecision | null>(null);
  const [conflictNote, setConflictNote] = useState('');
  const [conflictError, setConflictError] = useState<string | null>(null);

  const issues = useQuery({
    queryKey: ['issues', status, severity, issueType, search],
    queryFn: () => {
      const params = new URLSearchParams({
        page: '1',
        pageSize: '100',
        status,
        severity,
        issueType,
        sort: 'last_seen_at',
        order: 'desc',
      });
      if (search.trim()) params.set('q', search.trim());
      return api.get<Paginated<IssueListItem>>(`/issues?${params.toString()}`);
    },
  });

  const drift = useQuery({
    queryKey: ['drift', driftStatus],
    queryFn: () =>
      api.get<Paginated<SchemaDriftEntry>>(
        `/issues/drift?page=1&pageSize=50&status=${driftStatus}`,
      ),
  });

  const activity = useQuery({
    queryKey: ['repair-activity', activityAction, activityStatus, activityPage],
    enabled: tab === 'activity',
    queryFn: () =>
      api.get<Paginated<RepairActivityItem>>(
        `/issues/repair-activity?page=${activityPage}&pageSize=${ACTIVITY_PAGE_SIZE}&action=${activityAction}&status=${activityStatus}`,
      ),
  });

  const detail = useQuery({
    queryKey: ['issue', selectedId],
    enabled: selectedId !== null,
    queryFn: () => api.get<{ issue: IssueDetail }>(`/issues/${selectedId}`),
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['issues'] });
    void queryClient.invalidateQueries({ queryKey: ['issue', selectedId] });
    void queryClient.invalidateQueries({ queryKey: ['sync-jobs'] });
    void queryClient.invalidateQueries({ queryKey: ['drift'] });
    void queryClient.invalidateQueries({ queryKey: ['repair-activity'] });
  }

  const retry = useMutation({
    mutationFn: (issueId: string) =>
      api.post<RepairResult>(`/issues/${issueId}/retry`, { replayFromSource }),
    onSuccess: (result) => {
      if (result.status === 'succeeded') toast.success(result.message);
      else toast.error(result.message);
      setAction(null);
      setReason('');
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error)),
  });

  const skip = useMutation({
    mutationFn: (issueId: string) =>
      api.post<RepairResult>(`/issues/${issueId}/skip`, {
        reason: reason.trim(),
        ...(confirmation.trim() ? { confirmation: confirmation.trim() } : {}),
      }),
    onSuccess: (result) => {
      if (result.status === 'succeeded') toast.success(result.message);
      else toast.error(result.message);
      setAction(null);
      setReason('');
      setConfirmation('');
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error)),
  });

  const resolve = useMutation({
    mutationFn: (issueId: string) =>
      api.post<RepairResult>(`/issues/${issueId}/resolve`, {
        reason: reason.trim(),
        ...(confirmation.trim() ? { confirmation: confirmation.trim() } : {}),
      }),
    onSuccess: (result) => {
      if (result.status === 'succeeded') toast.success(result.message);
      else toast.error(result.message);
      setAction(null);
      setReason('');
      setConfirmation('');
      invalidate();
    },
    onError: (error) => setActionError(messageOf(error)),
  });

  const acknowledge = useMutation({
    mutationFn: (issueId: string) =>
      api.post<RepairResult>(
        `/issues/${issueId}/acknowledge`,
        ackNote.trim() ? { note: ackNote.trim() } : {},
      ),
    onSuccess: (result) => {
      toast.success(result.message);
      setAckTarget(null);
      setAckNote('');
      invalidate();
    },
    onError: (error) => toast.error(messageOf(error)),
  });

  const settleConflict = useMutation({
    mutationFn: (input: { issueId: string; decision: ConflictDecision }) =>
      api.post<ConflictResolutionResult>(`/issues/${input.issueId}/conflict`, {
        decision: input.decision,
        ...(conflictNote.trim() ? { note: conflictNote.trim() } : {}),
      }),
    onSuccess: (result) => {
      if (result.status === 'succeeded') toast.success(result.message);
      else toast.error(result.message);
      setConflictDecision(null);
      setConflictNote('');
      setConflictError(null);
      invalidate();
    },
    onError: (error) => setConflictError(messageOf(error)),
  });

  function openAction(next: 'retry' | 'skip' | 'resolve') {
    setActionError(null);
    setReason('');
    setConfirmation('');
    setReplayFromSource(false);
    setAction(next);
  }

  function openIssue(issueId: string) {
    setAction(null);
    setConflictDecision(null);
    setConflictNote('');
    setConflictError(null);
    setSelectedId(issueId);
  }

  /** Downloads the queue as CSV with exactly the filters currently on screen. */
  async function exportIssues() {
    setExporting(true);
    try {
      const params = new URLSearchParams({
        status,
        severity,
        issueType,
        sort: 'last_seen_at',
        order: 'desc',
      });
      if (search.trim()) params.set('q', search.trim());
      await apiDownload(`${api.base}/issues/export?${params.toString()}`, 'syncfix-issues.csv');
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setExporting(false);
    }
  }

  const items = issues.data?.items ?? [];
  const issue = detail.data?.issue ?? null;
  const driftItems = drift.data?.items ?? [];
  const activityItems = activity.data?.items ?? [];

  return (
    <Page
      title="Issues"
      description="Every failed record stays visible until it is fixed, retried safely, skipped or resolved. Nothing is silently dropped."
      actions={
        <Button
          onClick={() => {
            if (tab === 'queue') void issues.refetch();
            else if (tab === 'drift') void drift.refetch();
            else void activity.refetch();
          }}
          loading={issues.isFetching || drift.isFetching || activity.isFetching}
        >
          Refresh
        </Button>
      }
    >
      <div className="mb-4">
        <Tabs
          tabs={ISSUE_TABS.map((entry) => ({
            key: entry.key,
            label:
              entry.key === 'drift' && drift.data
                ? `${entry.label} (${formatNumber(drift.data.total)})`
                : entry.label,
          }))}
          value={tab}
          onChange={setTab}
          label="Issue views"
          idPrefix="issue"
        />
      </div>

      <div
        role="tabpanel"
        id={`issue-panel-${tab}`}
        aria-labelledby={`issue-tab-${tab}`}
      >
      {tab === 'queue' ? (
        <Card bodyClassName="p-0">
          <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
            <Field label="Search" className="w-52">
              {({ id }) => (
                <Input
                  id={id}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Message or record key"
                />
              )}
            </Field>
            <Field label="Status" className="w-36">
              {({ id }) => (
                <Select id={id} value={status} onChange={(event) => setStatus(event.target.value)}>
                  <option value="all">All</option>
                  {ISSUE_STATUSES.map((entry) => (
                    <option key={entry} value={entry}>
                      {humanizeStatus(entry)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Severity" className="w-36">
              {({ id }) => (
                <Select
                  id={id}
                  value={severity}
                  onChange={(event) => setSeverity(event.target.value)}
                >
                  <option value="all">All</option>
                  {ISSUE_SEVERITIES.map((entry) => (
                    <option key={entry} value={entry}>
                      {humanizeStatus(entry)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Type" className="w-56">
              {({ id }) => (
                <Select
                  id={id}
                  value={issueType}
                  onChange={(event) => setIssueType(event.target.value)}
                >
                  <option value="all">All types</option>
                  {ISSUE_TYPES.map((entry) => (
                    <option key={entry} value={entry}>
                      {ISSUE_TYPE_LABELS[entry]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <p className="mb-2 text-xs text-ink-subtle">
              {issues.data ? `${formatNumber(issues.data.total)} issue(s)` : 'Loading…'}
            </p>
            <Button
              size="sm"
              className="mb-2 ml-auto"
              loading={exporting}
              title="Download this filtered queue as a CSV file."
              onClick={() => void exportIssues()}
            >
              Export CSV
            </Button>
          </div>

          {issues.isPending ? (
            <TableSkeleton rows={5} columns={6} />
          ) : issues.isError ? (
            <div className="p-5">
              <ErrorState message={messageOf(issues.error)} onRetry={() => void issues.refetch()} />
            </div>
          ) : items.length === 0 ? (
            <div className="p-5">
              <EmptyState
                title="No issues in this view"
                description="If a run fails a record, the issue appears here with the error code, the record key and whether a safe retry is possible."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Sync issues</caption>
                <thead className="border-b border-line text-left text-xs text-ink-subtle">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">Issue</th>
                    <th scope="col" className="px-4 py-3 font-medium">Job / record</th>
                    <th scope="col" className="px-4 py-3 font-medium">Severity</th>
                    <th scope="col" className="px-4 py-3 font-medium">Status</th>
                    <th scope="col" className="px-4 py-3 font-medium">Attempts</th>
                    <th scope="col" className="px-4 py-3 font-medium">Last seen</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((entry) => (
                    <tr key={entry.id} className="border-b border-line align-top last:border-0">
                      <td className="px-4 py-3">
                        <p className="font-medium text-ink">{ISSUE_TYPE_LABELS[entry.issueType]}</p>
                        <p className="mt-0.5 max-w-md text-xs text-ink-muted">{entry.safeMessage}</p>
                        {entry.errorCode ? (
                          <p className="mt-1 font-mono text-xs text-ink-subtle">{entry.errorCode}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-ink-muted">
                        <p className="text-sm">{entry.syncJobName}</p>
                        <p className="font-mono text-xs text-ink-subtle">
                          {entry.recordKey ?? 'not record-specific'}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={entry.severity} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={entry.status} />
                      </td>
                      <td className="px-4 py-3 text-ink-muted">{entry.attemptCount}</td>
                      <td className="px-4 py-3 text-ink-muted">
                        <span title={formatDateTime(entry.lastSeenAt)}>
                          {relativeTime(entry.lastSeenAt)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Button size="sm" variant="ghost" onClick={() => openIssue(entry.id)}>
                          Open
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : tab === 'drift' ? (
        <div>
          <div className="dashboard-hero mb-4 grid gap-4 p-5 sm:grid-cols-[1fr_auto]">
            <div>
              <p className="dashboard-kicker">Drift detection</p>
              <h2 className="mt-1.5 text-lg">Unknown source fields, surfaced before they are lost.</h2>
              <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
                The engine compares each page against the fields it already knows. Anything new is
                recorded as an issue instead of being dropped, and stays here until a human maps it
                or acknowledges it.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 self-start sm:min-w-64">
              <StatTile
                label="Findings"
                value={drift.data ? formatNumber(drift.data.total) : '—'}
              />
              <StatTile
                label="Jobs on page"
                value={new Set(driftItems.map((entry) => entry.syncJobId)).size}
              />
            </div>
          </div>

          <Card bodyClassName="p-0">
            <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
              <Field label="Show" className="w-48">
                {({ id }) => (
                  <Select
                    id={id}
                    value={driftStatus}
                    onChange={(event) => setDriftStatus(event.target.value as 'open' | 'all')}
                  >
                    <option value="open">Open findings</option>
                    <option value="all">Include acknowledged</option>
                  </Select>
                )}
              </Field>
              <p className="mb-2 text-xs text-ink-subtle">
                {drift.data ? `${formatNumber(drift.data.total)} finding(s)` : 'Loading…'}
              </p>
            </div>

            {drift.isPending ? (
              <TableSkeleton rows={3} columns={3} />
            ) : drift.isError ? (
              <div className="p-5">
                <ErrorState message={messageOf(drift.error)} onRetry={() => void drift.refetch()} />
              </div>
            ) : driftItems.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No schema drift recorded"
                  description="When a source starts returning fields SyncFix has not seen before, the finding appears here with the field names and the job that saw them."
                />
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {driftItems.map((entry) => (
                  <li key={entry.issueId} className="px-4 py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-ink">{entry.syncJobName}</p>
                          <StatusBadge status={entry.severity} />
                          <StatusBadge status={entry.status} />
                        </div>
                        <p className="mt-1 max-w-2xl text-sm text-ink-muted">{entry.safeMessage}</p>
                        {entry.unknownFields.length > 0 ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {entry.unknownFields.map((field) => (
                              <code
                                key={field}
                                className="rounded bg-surface-sunken px-1.5 py-0.5 font-mono text-xs text-ink"
                              >
                                {field}
                              </code>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-2 text-xs text-ink-subtle">
                            No field names were stored on this finding.
                          </p>
                        )}
                        <p className="mt-2 text-xs text-ink-subtle">
                          First seen {formatDateTime(entry.firstSeenAt)} · last seen{' '}
                          {relativeTime(entry.lastSeenAt)} · {entry.attemptCount} sighting(s)
                          {entry.resolutionReason ? ` · ${entry.resolutionReason}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="ghost" onClick={() => openIssue(entry.issueId)}>
                          View issue
                        </Button>
                        {entry.status === 'open' || entry.status === 'retrying' ? (
                          <Button
                            size="sm"
                            onClick={() => {
                              setAckTarget(ackTarget === entry.issueId ? null : entry.issueId);
                              setAckNote('');
                            }}
                          >
                            {ackTarget === entry.issueId ? 'Cancel' : 'Acknowledge'}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {ackTarget === entry.issueId ? (
                      <div className="mt-3 rounded-lg border border-line bg-surface-sunken/40 p-3">
                        <Field
                          label="Acknowledgement note"
                          hint="Optional. Stored on the issue and in the audit log."
                        >
                          {({ id, describedBy }) => (
                            <Textarea
                              id={id}
                              aria-describedby={describedBy}
                              rows={2}
                              value={ackNote}
                              onChange={(event) => setAckNote(event.target.value)}
                              placeholder="Reviewed the new fields; mapping update is planned."
                            />
                          )}
                        </Field>
                        <div className="mt-2 flex gap-2">
                          <Button size="sm" onClick={() => setAckTarget(null)}>
                            Cancel
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={acknowledge.isPending}
                            onClick={() => acknowledge.mutate(entry.issueId)}
                          >
                            Acknowledge drift
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : (
        <div>
          <div className="dashboard-hero mb-4 grid gap-4 p-5 sm:grid-cols-[1fr_auto]">
            <div>
              <p className="dashboard-kicker">Repair audit trail</p>
              <h2 className="mt-1.5 text-lg">Who did what, and whether it actually worked.</h2>
              <p className="mt-1.5 max-w-2xl text-sm text-ink-muted">
                Every retry, skip and resolve is an attempt with an outcome. Rejected attempts are
                kept too, so a blocked repair is evidence rather than a silent no-op.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 self-start sm:min-w-64">
              <StatTile
                label="Attempts"
                value={activity.data ? formatNumber(activity.data.total) : '—'}
              />
              <StatTile
                label="Page"
                value={activity.data ? `${activity.data.page}/${activity.data.totalPages}` : '—'}
              />
            </div>
          </div>

          <Card bodyClassName="p-0">
            <div className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3">
              <Field label="Action" className="w-40">
                {({ id }) => (
                  <Select
                    id={id}
                    value={activityAction}
                    onChange={(event) => {
                      setActivityAction(event.target.value);
                      setActivityPage(1);
                    }}
                  >
                    {ACTIVITY_ACTIONS.map((entry) => (
                      <option key={entry} value={entry}>
                        {entry === 'all' ? 'All actions' : entry}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Outcome" className="w-40">
                {({ id }) => (
                  <Select
                    id={id}
                    value={activityStatus}
                    onChange={(event) => {
                      setActivityStatus(event.target.value);
                      setActivityPage(1);
                    }}
                  >
                    {ACTIVITY_STATUSES.map((entry) => (
                      <option key={entry} value={entry}>
                        {entry === 'all' ? 'All outcomes' : entry}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <p className="mb-2 text-xs text-ink-subtle">
                {activity.data ? `${formatNumber(activity.data.total)} attempt(s)` : 'Loading…'}
              </p>
            </div>

            {activity.isPending ? (
              <TableSkeleton rows={5} columns={5} />
            ) : activity.isError ? (
              <div className="p-5">
                <ErrorState
                  message={messageOf(activity.error)}
                  onRetry={() => void activity.refetch()}
                />
              </div>
            ) : activityItems.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No repair attempts in this view"
                  description="Retry, skip or resolve an issue and the attempt appears here with its actor and outcome."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">Repair attempts</caption>
                  <thead className="border-b border-line text-left text-xs text-ink-subtle">
                    <tr>
                      <th scope="col" className="px-4 py-3 font-medium">When</th>
                      <th scope="col" className="px-4 py-3 font-medium">Actor</th>
                      <th scope="col" className="px-4 py-3 font-medium">Action</th>
                      <th scope="col" className="px-4 py-3 font-medium">Outcome</th>
                      <th scope="col" className="px-4 py-3 font-medium">Issue / job</th>
                      <th scope="col" className="px-4 py-3 text-right font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activityItems.map((entry) => (
                      <tr key={entry.id} className="border-b border-line align-top last:border-0">
                        <td className="px-4 py-3 text-ink-muted">
                          <span title={formatDateTime(entry.startedAt)}>
                            {relativeTime(entry.startedAt)}
                          </span>
                          <p className="text-xs text-ink-subtle">{formatDateTime(entry.startedAt)}</p>
                        </td>
                        <td className="px-4 py-3 text-ink-muted">
                          {entry.initiatedByName ?? (
                            <span className="text-xs text-ink-subtle">System</span>
                          )}
                        </td>
                        <td className="px-4 py-3 capitalize text-ink-muted">{entry.action}</td>
                        <td className="px-4 py-3">
                          <StatusBadge status={entry.status} />
                        </td>
                        <td className="px-4 py-3 text-ink-muted">
                          <p className="text-sm">{ISSUE_TYPE_LABELS[entry.issueType]}</p>
                          <p className="text-xs text-ink-subtle">{entry.syncJobName}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="max-w-md text-xs text-ink-muted">{summaryText(entry)}</p>
                          <div className="mt-1 text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openIssue(entry.issueId)}
                            >
                              Open issue
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activity.data && activity.data.totalPages > 1 ? (
              <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-ink-muted">
                <span>
                  Page {activity.data.page} of {activity.data.totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={activityPage <= 1}
                    onClick={() => setActivityPage((value) => value - 1)}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    disabled={activityPage >= activity.data.totalPages}
                    onClick={() => setActivityPage((value) => value + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>
        </div>
      )}
      </div>

      <Modal
        open={selectedId !== null}
        onClose={() => {
          setSelectedId(null);
          setAction(null);
        }}
        title={issue ? ISSUE_TYPE_LABELS[issue.issueType] : 'Issue detail'}
        description={issue ? `${issue.syncJobName} · ${issue.safeMessage}` : 'Loading issue…'}
        size="lg"
        footer={
          issue ? (
            <>
              <Button variant="ghost" onClick={() => setSelectedId(null)}>
                Close
              </Button>
              <Button
                variant="secondary"
                disabled={issue.status === 'resolved' || issue.status === 'skipped'}
                title={
                  issue.status === 'resolved' || issue.status === 'skipped'
                    ? 'This issue is already closed.'
                    : 'Close the issue with a written reason.'
                }
                onClick={() => openAction('skip')}
              >
                Skip
              </Button>
              <Button
                variant="secondary"
                disabled={issue.status === 'resolved' || issue.status === 'skipped'}
                title={
                  issue.status === 'resolved' || issue.status === 'skipped'
                    ? 'This issue is already closed.'
                    : 'Mark the issue as resolved with a written reason.'
                }
                onClick={() => openAction('resolve')}
              >
                Resolve
              </Button>
              <Button
                variant="primary"
                disabled={!issue.canRetry || issue.status === 'resolved' || issue.status === 'skipped'}
                title={
                  !issue.canRetry
                    ? (issue.retryBlockedReason ?? 'This issue cannot be retried safely.')
                    : issue.status === 'resolved' || issue.status === 'skipped'
                      ? 'This issue is already closed.'
                      : 'Re-run only this record and keep an audit trail.'
                }
                onClick={() => openAction('retry')}
              >
                Retry safely
              </Button>
            </>
          ) : null
        }
      >
        {detail.isPending ? (
          <TableSkeleton rows={4} columns={2} />
        ) : detail.isError ? (
          <ErrorState message={messageOf(detail.error)} onRetry={() => void detail.refetch()} />
        ) : issue ? (
          <div className="space-y-4">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-ink-subtle">Status</dt>
                <dd>
                  <StatusBadge status={issue.status} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-subtle">Severity</dt>
                <dd>
                  <StatusBadge status={issue.severity} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-subtle">Record key</dt>
                <dd className="font-mono">{issue.recordKey ?? '-'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-subtle">Attempts</dt>
                <dd>{issue.attemptCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-subtle">First seen</dt>
                <dd>{formatDateTime(issue.firstSeenAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-subtle">Last seen</dt>
                <dd>{formatDateTime(issue.lastSeenAt)}</dd>
              </div>
            </dl>

            <div className="rounded-lg border border-line px-3 py-2">
              <p className="text-xs font-medium text-ink-muted">Probable next step</p>
              <p className="mt-1 text-sm text-ink">{issue.probableNextStep}</p>
            </div>

            {issue.issueType === 'conflict' &&
            issue.status !== 'resolved' &&
            issue.status !== 'skipped' ? (
              <div className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-3">
                <p className="text-sm font-medium text-ink">Conflict resolution</p>
                <p className="mt-1 text-xs text-ink-muted">
                  Choose which side wins. Accepting the source writes the source record to the
                  destination with the normal idempotent upsert; keeping the destination writes
                  nothing and records the decision.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    aria-pressed={conflictDecision === 'accept_source'}
                    variant={conflictDecision === 'accept_source' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setConflictError(null);
                      setConflictDecision(
                        conflictDecision === 'accept_source' ? null : 'accept_source',
                      );
                    }}
                  >
                    Accept source value
                  </Button>
                  <Button
                    size="sm"
                    aria-pressed={conflictDecision === 'keep_destination'}
                    variant={conflictDecision === 'keep_destination' ? 'primary' : 'secondary'}
                    onClick={() => {
                      setConflictError(null);
                      setConflictDecision(
                        conflictDecision === 'keep_destination' ? null : 'keep_destination',
                      );
                    }}
                  >
                    Keep destination value
                  </Button>
                </div>

                {conflictDecision ? (
                  <div className="mt-3 space-y-2">
                    <FormError message={conflictError} />
                    <Field
                      label="Note"
                      hint="Optional context stored with the decision and its repair attempt."
                    >
                      {({ id, describedBy }) => (
                        <Textarea
                          id={id}
                          aria-describedby={describedBy}
                          rows={2}
                          value={conflictNote}
                          onChange={(event) => setConflictNote(event.target.value)}
                        />
                      )}
                    </Field>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setConflictDecision(null)}>
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant={conflictDecision === 'accept_source' ? 'primary' : 'secondary'}
                        loading={settleConflict.isPending}
                        onClick={() =>
                          settleConflict.mutate({ issueId: issue.id, decision: conflictDecision })
                        }
                      >
                        {conflictDecision === 'accept_source'
                          ? 'Write source to destination'
                          : 'Keep destination'}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {!issue.canRetry && issue.retryBlockedReason ? (
              <p className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-ink">
                {issue.retryBlockedReason}
              </p>
            ) : null}

            {issue.redactedPayload ? (
              <div>
                <p className="mb-1 text-xs font-medium text-ink-muted">
                  Redacted source payload
                </p>
                <pre className="max-h-48 overflow-auto rounded-lg bg-surface-sunken p-3 font-mono text-xs text-ink">
                  {JSON.stringify(issue.redactedPayload, null, 2)}
                </pre>
              </div>
            ) : null}

            {issue.repairAttempts.length > 0 ? (
              <div>
                <p className="mb-1 text-xs font-medium text-ink-muted">Repair attempts</p>
                <ul className="space-y-1 text-sm">
                  {issue.repairAttempts.map((attempt) => (
                    <li
                      key={attempt.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-line px-2 py-1.5"
                    >
                      <span className="capitalize">
                        {attempt.action} · {formatDateTime(attempt.startedAt)}
                        {attempt.initiatedBy ? ` · ${attempt.initiatedBy}` : ''}
                      </span>
                      <span className="flex items-center gap-2">
                        {attempt.errorCode ? (
                          <span className="font-mono text-xs text-ink-subtle">
                            {attempt.errorCode}
                          </span>
                        ) : null}
                        <StatusBadge status={attempt.status} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="border-t border-line pt-4">
              {action === null ? (
                <p className="text-sm text-ink-muted">
                  Choose an action to continue. Retrying re-runs only this record and records an
                  audit event.
                </p>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm font-medium text-ink">
                    {action === 'retry'
                      ? 'Retry this record'
                      : action === 'skip'
                        ? 'Skip this issue'
                        : 'Resolve this issue manually'}
                  </p>
                  <FormError message={actionError} />
                  {action === 'retry' ? (
                    <Checkbox
                      label="Re-fetch from source"
                      hint="Read the record from the source instead of writing the stored payload. The adapter must support reading a single record."
                      checked={replayFromSource}
                      onChange={(event) => setReplayFromSource(event.target.checked)}
                    />
                  ) : (
                    <>
                      <Field
                        label="Reason"
                        required
                        hint="Stored on the issue and in the audit log (at least 3 characters)."
                      >
                        {({ id, describedBy }) => (
                          <Textarea
                            id={id}
                            aria-describedby={describedBy}
                            rows={3}
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                          />
                        )}
                      </Field>
                      <Field
                        label="Typed confirmation"
                        hint={`Only needed when overriding a still-failing run: ${DESTRUCTIVE_REPAIR_PHRASE}`}
                      >
                        {({ id, describedBy }) => (
                          <Input
                            id={id}
                            aria-describedby={describedBy}
                            value={confirmation}
                            onChange={(event) => setConfirmation(event.target.value)}
                          />
                        )}
                      </Field>
                    </>
                  )}
                  <div className="flex gap-2">
                    <Button onClick={() => setAction(null)}>Cancel</Button>
                    <Button
                      variant="primary"
                      loading={retry.isPending || skip.isPending || resolve.isPending}
                      disabled={action !== 'retry' && reason.trim().length < 3}
                      onClick={() => {
                        setActionError(null);
                        if (!issue) return;
                        if (action === 'retry') retry.mutate(issue.id);
                        else if (action === 'skip') skip.mutate(issue.id);
                        else resolve.mutate(issue.id);
                      }}
                    >
                      {action === 'retry' ? 'Retry now' : action === 'skip' ? 'Skip issue' : 'Resolve'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </Page>
  );
}
