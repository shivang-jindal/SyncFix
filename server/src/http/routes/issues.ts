import { Router } from 'express';
import { z } from 'zod';

import {
  acknowledgeDriftSchema,
  DESTRUCTIVE_REPAIR_PHRASE,
  driftListQuerySchema,
  idParamSchema,
  issueExportQuerySchema,
  issueListQuerySchema,
  ISSUE_TYPE_LABELS,
  reconciliationRepairSchema,
  repairActivityQuerySchema,
  RepairContext,
  resolveConflictSchema,
  resolveIssueSchema,
  retryIssueSchema,
  skipIssueSchema,
  toCsv,
} from '@syncfix/shared';

import type { Services } from '../../container.js';
import { asyncHandler, requirePermission } from '../middleware.js';
import { validate } from '../validate.js';

const issueParams = z.object({
  organizationId: idParamSchema.shape.id,
  issueId: idParamSchema.shape.id,
});

export function issueRouter(services: Services): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    validate({ query: issueListQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as never;
      res.json(await services.issues.list(req.organization!.id, query));
    }),
  );

  router.get(
    '/drift',
    validate({ query: driftListQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as never;
      res.json(await services.issues.driftList(req.organization!.id, query));
    }),
  );

  router.get(
    '/repair-activity',
    validate({ query: repairActivityQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as never;
      res.json(await services.repairs.activity(req.organization!.id, query));
    }),
  );

  /**
   * CSV export of the queue with the same filters as the list view. Cells go
   * through the shared escaper, so a message starting with `=` cannot become a
   * spreadsheet formula. Registered before `/:issueId`.
   */
  router.get(
    '/export',
    validate({ query: issueExportQuerySchema }),
    asyncHandler(async (req, res) => {
      const query = req.query as never;
      const rows = await services.issues.exportRows(req.organization!.id, query);
      const csv = toCsv(
        rows.map((issue) => [
          issue.id,
          ISSUE_TYPE_LABELS[issue.issueType] ?? issue.issueType,
          issue.severity,
          issue.status,
          issue.syncJobName,
          issue.recordKey,
          issue.errorCode,
          issue.safeMessage,
          issue.attemptCount,
          issue.canRetry ? 'yes' : 'no',
          issue.firstSeenAt,
          issue.lastSeenAt,
          issue.resolvedAt,
          issue.resolutionReason,
        ]),
        [
          'Issue ID',
          'Type',
          'Severity',
          'Status',
          'Sync job',
          'Record key',
          'Error code',
          'Message',
          'Attempts',
          'Retryable',
          'First seen',
          'Last seen',
          'Resolved at',
          'Resolution',
        ],
      );
      const filename = `syncfix-issues-${new Date().toISOString().slice(0, 10)}.csv`;
      res
        .status(200)
        .setHeader('content-type', 'text/csv; charset=utf-8')
        .setHeader('content-disposition', `attachment; filename="${filename}"`)
        .send(csv);
    }),
  );

  /**
   * Reconciliation summary and pattern-based repair. Registered before
   * `/:issueId` so the literal path is never read as an issue id.
   */
  router.get(
    '/reconciliation',
    asyncHandler(async (req, res) => {
      res.json(await services.reconciliation.summary(req.organization!.id));
    }),
  );

  router.post(
    '/reconciliation/repair',
    requirePermission('issue.repair'),
    validate({ body: reconciliationRepairSchema }),
    asyncHandler(async (req, res) => {
      const body = req.body as {
        syncJobId: string;
        issueType: string;
        errorCode: string | null;
        action: 'retry' | 'replay' | 'resolve_stale' | 'acknowledge_drift';
        note?: string;
      };
      res.json(
        await services.reconciliation.repairPattern({
          ctx: repairContext(req),
          syncJobId: body.syncJobId,
          issueType: body.issueType,
          errorCode: body.errorCode,
          action: body.action,
          ...(body.note ? { note: body.note } : {}),
        }),
      );
    }),
  );

  router.get(
    '/:issueId',
    validate({ params: issueParams }),
    asyncHandler(async (req, res) => {
      res.json({
        issue: await services.issues.detail(req.organization!.id, req.params.issueId as string),
      });
    }),
  );

  router.post(
    '/:issueId/retry',
    requirePermission('issue.repair'),
    validate({ params: issueParams, body: retryIssueSchema }),
    asyncHandler(async (req, res) => {
      const body = req.body as { replayFromSource: boolean; note?: string };
      const result = await services.repairs.retry({
        ctx: repairContext(req),
        issueId: req.params.issueId as string,
        replayFromSource: body.replayFromSource,
        ...(body.note ? { note: body.note } : {}),
      });
      res.status(result.status === 'succeeded' ? 200 : 200).json(result);
    }),
  );

  router.post(
    '/:issueId/skip',
    requirePermission('issue.repair'),
    validate({ params: issueParams, body: skipIssueSchema.extend({ confirmation: z.string().optional() }) }),
    asyncHandler(async (req, res) => {
      const body = req.body as { reason: string; confirmation?: string };
      const result = await services.repairs.skip({
        ctx: repairContext(req),
        issueId: req.params.issueId as string,
        reason: body.reason,
        ...(body.confirmation ? { confirmation: body.confirmation } : {}),
      });
      res.json(result);
    }),
  );

  router.post(
    '/:issueId/resolve',
    requirePermission('issue.repair'),
    validate({ params: issueParams, body: resolveIssueSchema }),
    asyncHandler(async (req, res) => {
      const body = req.body as { reason: string; confirmation?: string };
      const result = await services.repairs.resolve({
        ctx: repairContext(req),
        issueId: req.params.issueId as string,
        reason: body.reason,
        ...(body.confirmation ? { confirmation: body.confirmation } : {}),
      });
      res.json(result);
    }),
  );

  router.post(
    '/:issueId/acknowledge',
    requirePermission('issue.repair'),
    validate({ params: issueParams, body: acknowledgeDriftSchema }),
    asyncHandler(async (req, res) => {
      const body = req.body as { note?: string };
      const result = await services.repairs.acknowledgeDrift({
        ctx: repairContext(req),
        issueId: req.params.issueId as string,
        ...(body.note ? { note: body.note } : {}),
      });
      res.json(result);
    }),
  );

  router.post(
    '/:issueId/conflict',
    requirePermission('issue.repair'),
    validate({ params: issueParams, body: resolveConflictSchema }),
    asyncHandler(async (req, res) => {
      const body = req.body as { decision: 'accept_source' | 'keep_destination'; note?: string };
      const result = await services.repairs.resolveConflict({
        ctx: repairContext(req),
        issueId: req.params.issueId as string,
        decision: body.decision,
        ...(body.note ? { note: body.note } : {}),
      });
      res.json(result);
    }),
  );

  return router;
}

function repairContext(req: {
  organization?: { id: string };
  principal?: { user: { id: string } };
  permissions?: string[];
  requestId: string;
  clientIp: string | null;
}): RepairContext {
  return {
    organizationId: req.organization!.id,
    actorUserId: req.principal!.user.id,
    mayRepairDestructively: (req.permissions ?? []).includes('issue.repair.destructive'),
    requestId: req.requestId,
    ipAddress: req.clientIp,
  };
}

export { DESTRUCTIVE_REPAIR_PHRASE };