'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { ErrorBox } from '@/components/ui';
import { post } from '@/lib/client/api';

function Join() {
  const token = useSearchParams().get('token') ?? '';
  const [error, setError] = useState<unknown>(null);

  async function accept(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name'));
    try {
      await post('/api/invites/accept', { token, name });
      window.location.href = '/';
    } catch (err) {
      setError(err);
    }
  }

  return (
    <main style={{ maxWidth: 420, margin: '80px auto' }}>
      <section className="card stack">
        <h1>Join your team on Ledgerly</h1>
        {!token ? (
          <p className="muted">This invite link is incomplete. Ask your admin for a new one.</p>
        ) : (
          <form className="stack" onSubmit={accept}>
            <label>
              Your name
              <input name="name" required minLength={2} maxLength={80} />
            </label>
            <ErrorBox error={error} />
            <button>Join team</button>
          </form>
        )}
      </section>
    </main>
  );
}

export default function JoinPage() {
  return (
    <Suspense>
      <Join />
    </Suspense>
  );
}
