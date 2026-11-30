// "My account": who you are, and changing your password. Users whose password
// was chosen by someone else are sent here first and can't leave until they
// pick their own (see RequireAuth in routes/AppRoutes.jsx).

import { useState } from 'react';
import { useDispatch } from 'react-redux';
import { KeyRound } from 'lucide-react';
import { useChangePasswordMutation } from '../../features/auth/authApi';
import { passwordChanged } from '../../features/auth/authSlice';
import { errorMessage } from '../../services/api';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { Button, Card, Field, Input, PageHeader } from '../../components/ui';

export default function AccountPage() {
  const dispatch = useDispatch();
  const notify = useNotify();
  const { user, company } = useSession();
  const [changePassword, { isLoading, error, reset }] = useChangePasswordMutation();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const set = (k) => (e) => { reset(); setForm({ ...form, [k]: e.target.value }); };
  const mismatch = form.confirm && form.newPassword !== form.confirm;

  const submit = async (e) => {
    e.preventDefault();
    if (mismatch) return;
    try {
      await changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword }).unwrap();
      dispatch(passwordChanged());
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      notify.success('Password changed. Other devices have been signed out.');
    } catch {
      /* shown below the form */
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader title="My account" description={`${user?.name} · ${user?.email}${company?.name ? ` · ${company.name}` : ''}`} />

      {user?.mustChangePassword && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Your password was set by someone else. Please choose your own password to continue.
        </div>
      )}

      <Card title="Change password" className="max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <Field label={user?.mustChangePassword ? 'Password you were given' : 'Current password'}>
            <Input type="password" autoComplete="current-password" required value={form.currentPassword} onChange={set('currentPassword')} />
          </Field>
          <Field label="New password" hint="At least 8 characters">
            <Input type="password" autoComplete="new-password" required minLength={8} value={form.newPassword} onChange={set('newPassword')} />
          </Field>
          <Field label="Type the new password again">
            <Input type="password" autoComplete="new-password" required value={form.confirm} onChange={set('confirm')} />
          </Field>
          {mismatch && <p className="text-sm text-rose-600">The two new passwords don't match.</p>}
          {error && <p className="text-sm text-rose-600">{errorMessage(error)}</p>}
          <Button type="submit" icon={KeyRound} loading={isLoading} disabled={mismatch}>Change password</Button>
          <p className="text-xs text-slate-500">Changing your password signs you out on every other device.</p>
        </form>
      </Card>
    </div>
  );
}
