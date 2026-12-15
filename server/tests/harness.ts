/**
 * Test harness.
 *
 * Every integration test runs against a real PostgreSQL engine (PGlite) with
 * the production migrations applied, so schema, constraints, transactions and
 * tenant scoping behave exactly as they will in production.
 */

import { createServices, type Services } from '../src/container.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import { createDatabase, runMigrations, type DatabaseHandle } from '../src/db/client.js';
import { createLogger } from '../src/logger.js';

export interface TestContext {
  handle: DatabaseHandle;
  services: Services;
  config: AppConfig;
  close: () => Promise<void>;
}

export async function createTestContext(overrides: Record<string, string> = {}): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    EMAIL_PROVIDER: 'disabled',
    WORKER_ENABLED: 'false',
    SESSION_COOKIE_NAME: 'syncfix_test',
    ENCRYPTION_KEY: 'a3d4d12f3fed34c1df5a35a0d3cca82fc9eade1708ff6e2208b1e6a43306c036',
    ...overrides,
  } as NodeJS.ProcessEnv);

  const handle = await createDatabase({ memory: true });
  await runMigrations(handle);

  const services = createServices({
    db: handle.db,
    config,
    logger: createLogger({ level: 'silent', isProduction: false, name: 'test' }),
  });

  return {
    handle,
    services,
    config,
    close: async () => {
      await handle.close();
    },
  };
}

export async function seedTenant(
  context: TestContext,
  input: { email: string; organizationName: string; baseCurrency?: string },
) {
  const { user } = await context.services.auth.register({
    email: input.email,
    password: 'a-very-long-test-password',
    displayName: 'Test Owner',
  });
  const organization = await context.services.organizations.create({
    name: input.organizationName,
    countryCode: 'US',
    timezone: 'UTC',
    baseCurrency: input.baseCurrency ?? 'USD',
    ownerId: user.id,
  });
  await context.services.email.seedTemplates(organization.id);
  return { user, organization };
}

/**
 * Creates the two REST connections and one mapped sync job that most
 * service-level tests need. It never calls the network: the adapters are only
 * exercised when a test explicitly runs the engine.
 */
export async function seedSyncJob(
  context: TestContext,
  tenant: { user: { id: string }; organization: { id: string } },
  options: {
    conflictPolicy?: string;
    name?: string;
    mappings?: Array<{ sourcePath: string; destinationPath: string }>;
  } = {},
) {
  const common = {
    organizationId: tenant.organization.id,
    actorUserId: tenant.user.id,
    provider: 'rest',
    environment: 'production',
    scopes: [] as string[],
    credentials: { token: 'test-token' },
    settings: { baseUrl: 'https://sync.example.test', authScheme: 'bearer' as const },
  };

  const source = await context.services.connections.create({ ...common, name: 'Source API' });
  const destination = await context.services.connections.create({
    ...common,
    name: 'Destination API',
  });

  const job = await context.services.syncJobs.create({
    organizationId: tenant.organization.id,
    actorUserId: tenant.user.id,
    name: options.name ?? 'Contacts sync',
    sourceConnectionId: source.id,
    destinationConnectionId: destination.id,
    sourceEntity: 'contacts',
    destinationEntity: 'contacts',
    conflictPolicy: options.conflictPolicy ?? 'manual_review',
    scheduleCron: null,
    timezone: 'UTC',
    batchSize: 50,
    retryPolicy: { mode: 'safe_only', maxAttempts: 3, backoffSeconds: 60 },
    filters: [],
    mappings: (options.mappings ?? [{ sourcePath: 'name', destinationPath: 'name' }]).map(
      (mapping, index) => ({
        sourcePath: mapping.sourcePath,
        destinationPath: mapping.destinationPath,
        sourceType: 'string',
        destinationType: 'string',
        transformType: 'none',
        transformConfig: {},
        required: false,
        sortOrder: index,
      }),
    ),
  });

  return { source, destination, job };
}