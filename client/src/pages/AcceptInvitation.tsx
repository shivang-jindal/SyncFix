import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';

import { acceptInvitationSchema } from '@syncfix/shared';

import { Button, FormError, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useSession } from '../lib/session';
import { AuthLayout } from './AuthLayout';

export function AcceptInvitationPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { refresh } = useSession();
  const token = searchParams.get('token') ?? '';
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () => {
      const parsed = acceptInvitationSchema.safeParse({ token });
      if (!parsed.success) throw new ApiError(400, null, 'This invitation link is not valid.');
      return api.post<{ organization: { id: string } }>('/auth/accept-invitation', parsed.data);
    },
    onSuccess: async (result) => {
      await refresh();
      navigate(`/${result.organization.id}/dashboard`, { replace: true });
    },
    onError: (mutationError: unknown) => {
      setError(mutationError instanceof ApiError ? mutationError.message : 'Could not accept the invitation.');
    },
  });

  return (
    <AuthLayout title="Join the workspace" description="Invitations are single-use and expire after 7 days.">
      <div className="space-y-4">
        <FormError message={error} />
        {!token ? (
          <p className="text-sm text-ink-muted">
            This link is missing its invitation token. Open the link from your invitation email
            again, or ask an administrator for a new one.
          </p>
        ) : null}
        {mutation.isPending ? (
          <p className="flex items-center gap-2 text-sm text-ink-muted">
            <Spinner /> Joining…
          </p>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={!token}
            onClick={() => mutation.mutate()}
          >
            Accept invitation
          </Button>
        )}
      </div>
    </AuthLayout>
  );
}
