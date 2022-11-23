import React from 'react';
import Link from 'next/link';
import clsx from 'clsx';

export interface LayoutProps {
  activeNav?: 'overview' | 'dlq' | 'endpoints' | 'deliveries';
  children: React.ReactNode;
}

export function Layout({
  activeNav = 'overview',
  children
}: LayoutProps): React.ReactElement {
  return (
    <div className="hr-shell">
      <header className="hr-nav">
        <div className="hr-nav-left">
          <Link href="/">
            <a className="hr-brand">hookrelay</a>
          </Link>
          <nav className="hr-nav-links" aria-label="Primary">
            <Link href="/">
              <a className={clsx('hr-nav-link', activeNav === 'overview' && 'active')}>
                Overview
              </a>
            </Link>
            <Link href="/dlq">
              <a className={clsx('hr-nav-link', activeNav === 'dlq' && 'active')}>
                Dead-Letter Queue
              </a>
            </Link>
          </nav>
        </div>
        <span className="hr-badge-live">HMAC-SHA256 / tRPC v9</span>
      </header>
      <main className="hr-main">{children}</main>
    </div>
  );
}
