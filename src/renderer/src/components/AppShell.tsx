import type { ReactElement, ReactNode } from 'react';

export interface AppShellProps {
  readonly sidebar: ReactNode;
  readonly banner?: ReactNode;
  readonly toastMessage?: string | null;
  readonly children: ReactNode;
}

export function AppShell({ sidebar, banner, toastMessage, children }: AppShellProps): ReactElement {
  const showToast = typeof toastMessage === 'string' && toastMessage.trim().length > 0;

  return (
    <div className="app-shell">
      {sidebar}
      <main className="main-content">
        {banner}
        {children}
      </main>
      {showToast && (
        <div className="toast" role="status" aria-live="polite">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
