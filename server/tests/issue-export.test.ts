/**
 * Issue queue CSV export.
 *
 * The export must carry the same filters as the queue view, stay inside the
 * tenant, and never let a stored message become a spreadsheet formula.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';

import { createApp } from '../src/app.js';
import { createTestContext, seedSyncJob, seedTenant, type TestContext } from './harness.js';

let context: TestContext;
let app: Express;
let tenant: Awaited<ReturnType<typeof seedTenant>>;
let job: Awaited<ReturnType<typeof seedSyncJob>>;
let openIssueId: string;
let resolvedIssueId: string;
let formulaIssueId: string;

beforeAll(async () => {
  context = await createTestContext();
  app = createApp(context.services);
  tenant = await seedTenant(context, { email: 'export@test.local', organizationName: 'Export Co' });
  job = await seedSyncJob(context, tenant);

  openIssueId = await context.services.issues.record({
    organizationId: tenant.organization.id,
    syncJobId: job.job.id,
    syncRunId: null,
    recordKey: 'contact-1',
    issueType: 'destination_write_failed',
    severity: 'warning',
    errorCode: 'server_error',
    safeMessage: 'The destination answered 500.',
    retryable: true,
  });
  resolvedIssueId = await context.services.issues.record({
    organizationId: tenant.organization.id,
    syncJobId: job.job.id,
    syncRunId: null,
    recordKey: 'contact-2',
    issueType: 'validation_failed',
    severity: 'critical',
    errorCode: 'client_error',
    safeMessage: 'A required field was missing.',
    retryable: false,
  });
  await context.services.issues.markResolved({
    organizationId: tenant.organization.id,
    issueId: resolvedIssueId,
    actorUserId: tenant.user.id,
    reason: 'Corrected the mapping.',
  });
  formulaIssueId = await context.services.issues.record({
    organizationId: tenant.organization.id,
    syncJobId: job.job.id,
    syncRunId: null,
    recordKey: 'contact-3',
    issueType: 'transform_failed',
    severity: 'info',
    errorCode: 'transform_failed',
    safeMessage: '=SUM(1,2)',
    retryable: false,
  });
});

afterAll(async () => {
  await context.close();
});

async function login(email = 'export@test.local'): Promise<request.Agent> {
  const agent = request.agent(app);
  await agent
    .post('/api/v1/auth/login')
    .send({ email, password: 'a-very-long-test-password' })
    .expect(200);
  return agent;
}

function exportPath(organizationId = tenant.organization.id, query = ''): string {
  return `/api/v1/${organizationId}/issues/export${query ? `?${query}` : ''}`;
}

describe('GET /issues/export', () => {
  it('downloads the queue as a CSV attachment with a header row', async () => {
    const agent = await login();
    const response = await agent.get(exportPath()).expect(200);

    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toMatch(/attachment; filename="syncfix-issues-\d{4}-\d{2}-\d{2}\.csv"/);

    const body = response.text;
    expect(body.startsWith('\uFEFF')).toBe(true);
    expect(body).toContain('Issue ID,Type,Severity,Status,Sync job');
    expect(body).toContain(openIssueId);
    expect(body).toContain('Contacts sync');
  });

  it('honours the same filters as the queue view', async () => {
    const agent = await login();
    const open = await agent.get(exportPath(tenant.organization.id, 'status=open')).expect(200);
    expect(open.text).toContain(openIssueId);
    expect(open.text).not.toContain(resolvedIssueId);

    const warning = await agent.get(exportPath(tenant.organization.id, 'severity=warning')).expect(200);
    expect(warning.text).toContain(openIssueId);
    expect(warning.text).not.toContain(formulaIssueId);

    const searched = await agent
      .get(exportPath(tenant.organization.id, 'q=contact-3'))
      .expect(200);
    expect(searched.text).toContain(formulaIssueId);
    expect(searched.text).not.toContain(openIssueId);
  });

  it('does not let a stored message become a spreadsheet formula', async () => {
    const agent = await login();
    const response = await agent.get(exportPath()).expect(200);
    // The shared escaper prefixes the cell with a quote, then quotes it because
    // the value contains a comma.
    expect(response.text).toContain('"\'=SUM(1,2)"');
    expect(response.text).not.toContain(',=SUM');
  });

  it('is tenant scoped', async () => {
    const other = await seedTenant(context, {
      email: 'export-other@test.local',
      organizationName: 'Other Export Co',
    });
    const otherJob = await seedSyncJob(context, other);
    const otherIssueId = await context.services.issues.record({
      organizationId: other.organization.id,
      syncJobId: otherJob.job.id,
      syncRunId: null,
      recordKey: 'other-1',
      issueType: 'network_error',
      severity: 'warning',
      errorCode: 'timeout',
      safeMessage: 'The destination timed out.',
      retryable: true,
    });

    const agent = await login();
    const own = await agent.get(exportPath()).expect(200);
    expect(own.text).not.toContain(otherIssueId);
    // Same user, another organization's id: membership is enforced, not just filtering.
    await agent.get(exportPath(other.organization.id)).expect(404);
  });

  it('rejects a limit outside the allowed range', async () => {
    const agent = await login();
    await agent.get(exportPath(tenant.organization.id, 'limit=0')).expect(400);
    await agent.get(exportPath(tenant.organization.id, 'limit=10001')).expect(400);
  });
});
