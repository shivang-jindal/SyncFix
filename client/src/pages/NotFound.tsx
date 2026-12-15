import { Link } from 'react-router-dom';

import { Button, Card, EmptyState } from '../components/ui';

export function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-10">
      <Card className="w-full max-w-md">
        <EmptyState
          title="Page not found"
          description="That address does not match anything in SyncFix. Check the link, or go back to your workspace."
          action={
            <Link to="/">
              <Button variant="primary">Go to SyncFix</Button>
            </Link>
          }
        />
      </Card>
    </div>
  );
}