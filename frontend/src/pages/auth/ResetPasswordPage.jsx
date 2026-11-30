// Opened from the password-reset email (/reset-password?token=...). Public:
// the one-time token in the link is what proves who the user is.

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useResetPasswordMutation } from '../../features/auth/authApi';
import { errorMessage } from '../../services/api';
import { Button, Field, Input } from '../../components/ui';

export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [resetPassword, { isLoading, error, isSuccess }] = useResetPasswordMutation();
  const [form, setForm] = useState({ password: '', confirm: '' });
  const mismatch = form.confirm && form.password !== form.confirm;

  const submit = async (e) => {
    e.preventDefault();
    if (mismatch) return;
    try {
      await resetPassword({ token, password: form.password }).unwrap();
    } catch {
      /* shown below */
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="h-8 w-8" />
          <span className="text-lg font-semibold text-slate-900">StockFlow</span>
        </div>
        <h2 className="text-xl font-semibold text-slate-900">Choose a new password</h2>

        {!token && <p className="mt-4 text-sm text-rose-600">This link is incomplete. Open the link from the email again, or ask for a new one on the sign-in page.</p>}

        {isSuccess ? (
          <div className="mt-6 space-y-4">
            <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Your password has been changed. You can sign in with it now.</p>
            <Link to="/login" className="font-medium text-brand-700 hover:underline">Go to sign in</Link>
          </div>
        ) : token && (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <Field label="New password" hint="At least 8 characters">
              <Input type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            <Field label="Type it again">
              <Input type="password" autoComplete="new-password" required value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
            </Field>
            {mismatch && <p className="text-sm text-rose-600">The two passwords don't match.</p>}
            {error && <p className="text-sm text-rose-600">{errorMessage(error)}</p>}
            <Button type="submit" loading={isLoading} disabled={mismatch} className="w-full">Save new password</Button>
          </form>
        )}
        <p className="mt-6 text-center text-sm text-slate-500"><Link to="/login" className="hover:underline">Back to sign in</Link></p>
      </div>
    </div>
  );
}
