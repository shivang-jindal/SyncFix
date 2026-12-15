import type { ReactNode } from 'react';

import { PageHeader } from './ui';

interface PageProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  breadcrumb?: ReactNode;
  children: ReactNode;
}

/** Page content sits inside AppShell, which already provides the page padding. */
export function Page({ title, description, actions, breadcrumb, children }: PageProps) {
  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        {...(actions ? { actions } : {})}
        {...(breadcrumb ? { breadcrumb } : {})}
      />
      <div>{children}</div>
    </div>
  );
}
