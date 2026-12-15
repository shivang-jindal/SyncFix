import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';

import { createOrganizationSchema, SUPPORTED_CURRENCIES } from '@syncfix/shared';

import { Button, Card, Field, FormError, Input, Select } from '../components/ui';
import { ThemeToggle } from '../components/ThemeToggle';
import { api, ApiError } from '../lib/api';
import { useSession } from '../lib/session';

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Amsterdam',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Africa/Lagos',
  'Africa/Cairo',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Karachi',
  'Asia/Bangkok',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland',
];

export function CreateOrganizationPage() {
  const navigate = useNavigate();
  const { refresh } = useSession();
  const [form, setForm] = useState({
    name: '',
    countryCode: 'US',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    baseCurrency: 'USD',
  });
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const mutation = useMutation({
    mutationFn: () => {
      const parsed = createOrganizationSchema.safeParse(form);
      if (!parsed.success) {
        const fields: Record<string, string[]> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path.join('.') || 'form';
          (fields[key] ??= []).push(issue.message);
        }
        setErrors(fields);
        return Promise.reject(new ApiError(400, null, 'Please fix the highlighted fields.'));
      }
      return api.post<{ organization: { id: string } }>('/auth/organizations', parsed.data);
    },
    onSuccess: async (result) => {
      await refresh();
      navigate(`/${result.organization.id}/organization`, { replace: true });
    },
  });

  const timezoneOptions = TIMEZONES.includes(form.timezone)
    ? TIMEZONES
    : [form.timezone, ...TIMEZONES];

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-sunken px-4 py-10">
      <div className="w-full max-w-lg">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-md bg-brand-600 text-white">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true"><path d="M5 7h8a3 3 0 0 1 3 3v1M19 17h-8a3 3 0 0 1-3-3v-1M13 5l3 3-3 3M11 13l-3 3 3 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </span>
            <span className="text-base font-semibold text-ink">SyncFix</span>
          </div>
          <ThemeToggle />
        </div>
        <Card className="w-full" bodyClassName="p-5 sm:p-6">
          <h1 className="text-lg">Set up your business workspace</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Country, timezone and base currency are used for run schedules, report cut-offs and exports.
            You can change them later in Workspace settings.
          </p>

          <form
            className="mt-5 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              setErrors({});
              mutation.mutate();
            }}
            noValidate
          >
            <FormError
              message={
                mutation.error instanceof ApiError
                  ? mutation.error.message
                  : mutation.error
                    ? 'Could not create the workspace. Try again.'
                    : null
              }
            />

            <Field label="Business name" required error={errors.name?.[0]}>
              {({ id, describedBy, invalid }) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder="Studio North"
                  required
                />
              )}
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Country" required error={errors.countryCode?.[0]} hint="Two-letter ISO code.">
                {({ id, describedBy, invalid }) => (
                  <Input
                    id={id}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    maxLength={2}
                    value={form.countryCode}
                    onChange={(event) =>
                      setForm({ ...form, countryCode: event.target.value.toUpperCase() })
                    }
                    required
                  />
                )}
              </Field>

              <Field label="Base currency" required error={errors.baseCurrency?.[0]}>
                {({ id, describedBy, invalid }) => (
                  <Select
                    id={id}
                    aria-describedby={describedBy}
                    invalid={invalid}
                    value={form.baseCurrency}
                    onChange={(event) => setForm({ ...form, baseCurrency: event.target.value })}
                  >
                    {SUPPORTED_CURRENCIES.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>

            <Field
              label="Timezone"
              required
              error={errors.timezone?.[0]}
              hint="Reminder schedules and overdue calculations follow this timezone."
            >
              {({ id, describedBy, invalid }) => (
                <Select
                  id={id}
                  aria-describedby={describedBy}
                  invalid={invalid}
                  value={form.timezone}
                  onChange={(event) => setForm({ ...form, timezone: event.target.value })}
                >
                  {timezoneOptions.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </Select>
              )}
            </Field>

            <Button type="submit" variant="primary" loading={mutation.isPending} className="w-full">
              Create workspace
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
