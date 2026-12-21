/**
 * Issue notification severity gate.
 *
 * `notifyOnSeverity` is a minimum: an issue at or above the configured
 * severity must produce an email, anything below it must not. The handler is
 * exercised with a stub service container so the decision is tested without a
 * database or an email provider.
 */

import { describe, expect, it, vi } from 'vitest';

import type { Services } from '../src/container.js';
import { resolveHandler } from '../src/jobs/handlers.js';

function stubServices(notifyOnSeverity: string) {
  const queueToMany = vi.fn(async () => ({ sent: 1, queued: 1, deduplicated: 0 }));
  const services = {
    organizations: {
      getSettings: async () => ({
        issueNotificationEmails: ['ops@example.test'],
        notifyOnSeverity,
      }),
    },
    issues: {
      detail: async () => ({
        syncJobName: 'Contacts sync',
        safeMessage: 'The destination rejected the write.',
        probableNextStep: 'Retry the record.',
      }),
    },
    emailAdapter: {
      name: 'log',
      verifyConfiguration: async () => ({ ok: true }),
    },
    email: { queueToMany },
  } as unknown as Services;
  return { services, queueToMany };
}

const handler = resolveHandler('notification.issue_opened');

describe('notification.issue_opened severity gate', () => {
  it('sends a critical issue when the threshold is critical', async () => {
    const { services, queueToMany } = stubServices('critical');
    const outcome = await handler!(services, {
      organizationId: 'org',
      issueId: 'issue',
      severity: 'critical',
    });

    expect(queueToMany).toHaveBeenCalledTimes(1);
    expect(outcome.message).toContain('1 of 1');
  });

  it('sends a warning issue when the threshold is warning', async () => {
    const { services, queueToMany } = stubServices('warning');
    await handler!(services, { organizationId: 'org', issueId: 'issue', severity: 'warning' });
    expect(queueToMany).toHaveBeenCalledTimes(1);
  });

  it('holds back an info issue when the threshold is critical', async () => {
    const { services, queueToMany } = stubServices('critical');
    const outcome = await handler!(services, {
      organizationId: 'org',
      issueId: 'issue',
      severity: 'info',
    });

    expect(queueToMany).not.toHaveBeenCalled();
    expect(outcome.message).toContain('below the configured threshold');
  });

  it('holds back a warning issue when the threshold is critical', async () => {
    const { services, queueToMany } = stubServices('critical');
    await handler!(services, { organizationId: 'org', issueId: 'issue', severity: 'warning' });
    expect(queueToMany).not.toHaveBeenCalled();
  });
});
