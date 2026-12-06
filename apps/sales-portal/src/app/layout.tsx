import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Sales Portal — IdP dummy client',
  description: 'Second Next.js client app (hr-portal clone) for OIDC login + action-claims sync tests against the IdP',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
