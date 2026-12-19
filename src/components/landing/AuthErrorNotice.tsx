'use client';

import { useSearchParams } from 'next/navigation';

/** Shown when the GitHub OAuth callback redirects home with `?auth_error=…`. */
export function AuthErrorNotice() {
  if (!useSearchParams().get('auth_error')) return null;
  return (
    <p role="alert" className="mb-4 self-start rounded-md border border-danger-line bg-danger-bg px-3 py-2 text-[13px] text-danger">
      GitHub sign-in didn’t complete. Try again.
    </p>
  );
}
