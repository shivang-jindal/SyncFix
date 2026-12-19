/**
 * Mapping preview over HTTP.
 *
 * The endpoint applies the SAVED mappings to a fixture supplied by the caller:
 * no connection is called and no destination write happens. It is a POST
 * because the fixture travels in the body - a browser cannot send a body with
 * GET, which made the original GET route unreachable from the web client.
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

beforeAll(async () => {
  context = await createTestContext();
  app = createApp(context.services);
  tenant = await seedTenant(context, { email: 'preview@test.local', organizationName: 'Preview Co' });
  job = await seedSyncJob(context, tenant, {
    mappings: [
      { sourcePath: 'first_name', destinationPath: 'profile.firstName' },
      { sourcePath: 'email', destinationPath: 'contact.email' },
    ],
  });
});

afterAll(async () => {
  await context.close();
});

async function login(): Promise<request.Agent> {
  const agent = request.agent(app);
  await agent
    .post('/api/v1/auth/login')
    .send({ email: 'preview@test.local', password: 'a-very-long-test-password' })
    .expect(200);
  return agent;
}

function previewPath(): string {
  return `/api/v1/${tenant.organization.id}/sync-jobs/${job.job.id}/mappings/preview`;
}

describe('POST /sync-jobs/:jobId/mappings/preview', () => {
  it('transforms a fixture with the saved mappings and writes nothing', async () => {
    const agent = await login();
    const response = await agent
      .post(previewPath())
      .send({ fixture: [{ first_name: 'Ada', email: 'ada@example.com', ignored: 1 }] })
      .expect(200);

    expect(response.body.rows[0].destination).toEqual({
      profile: { firstName: 'Ada' },
      contact: { email: 'ada@example.com' },
    });
    // Unknown source fields are reported, never silently dropped.
    expect(response.body.rows[0].unmappedSourceFields).toEqual(['ignored']);
    expect(response.body.destinationWrites).toBe(0);
    expect(response.body.fixtureSource).toBe('local_development_fixture');
  });

  it('validates the fixture instead of crashing on it', async () => {
    const agent = await login();
    await agent.post(previewPath()).send({}).expect(400);
    await agent.post(previewPath()).send({ fixture: [] }).expect(400);
    await agent.post(previewPath()).send({ fixture: [1] }).expect(400);
    // The old body shape is refused with a validation error, not a 500.
    await agent
      .post(previewPath())
      .send({ filename: 'contacts.csv', csv: 'a,b', mapping: {} })
      .expect(400);
  });

  it('has no GET route, because a GET body cannot be sent from a browser', async () => {
    const agent = await login();
    await agent.get(previewPath()).expect(404);
  });

  it('is tenant scoped', async () => {
    const other = await seedTenant(context, {
      email: 'preview-other@test.local',
      organizationName: 'Other Preview Co',
    });
    const agent = await login();
    await agent
      .post(
        `/api/v1/${other.organization.id}/sync-jobs/${job.job.id}/mappings/preview`,
      )
      .send({ fixture: [{ first_name: 'Ada' }] })
      .expect(404);
  });
});
