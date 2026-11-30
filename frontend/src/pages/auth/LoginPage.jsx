// Login and sign-up, plus one-click demo accounts for local testing.

import { useState } from 'react';
import { useDispatch } from 'react-redux';
import { useForgotPasswordMutation, useLoginMutation, useRegisterMutation } from '../../features/auth/authApi';
import { sessionStarted } from '../../features/auth/authSlice';
import { errorMessage } from '../../services/api';
import { Button, Field, Input, Select } from '../../components/ui';
import { STATES } from '../../utils/plans';

const DEMO_ACCOUNTS = [
  { label: 'StockFlow owner', email: 'owner@stockflow.dev', password: 'Owner@123', note: 'you: all customers & revenue' },
  { label: 'Admin', email: 'admin@stockflow.dev', password: 'Admin@123', note: 'customer · all units' },
  { label: 'U1 manager', email: 'manager.u1@stockflow.dev', password: 'Manager@123', note: 'trading unit only' },
  { label: 'U2 manager', email: 'manager.u2@stockflow.dev', password: 'Manager@123', note: 'manufacturing only' },
  { label: 'U2 operator', email: 'operator.u2@stockflow.dev', password: 'Operator@123', note: 'shop floor' },
  { label: 'Viewer', email: 'viewer@stockflow.dev', password: 'Viewer@123', note: 'read only' },
];

// A new company gets a 14-day trial of the Growth plan; the person signing up
// becomes its admin and invites colleagues from the Users page.
function SignUpForm({ onDone }) {
  const [register, { isLoading, error }] = useRegisterMutation();
  const [form, setForm] = useState({ companyName: '', state: 'KA', gstin: '', name: '', email: '', password: '' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    try {
      const { data } = await register(form).unwrap();
      onDone(data);
    } catch {
      /* error is rendered below */
    }
  };

  return (
    <form onSubmit={submit} className="mt-6 space-y-4">
      <Field label="Company name"><Input required minLength={2} value={form.companyName} onChange={set('companyName')} placeholder="e.g. Sri Lakshmi Engineering" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="State" hint="For GST on our invoices">
          <Select value={form.state} onChange={set('state')}>{STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</Select>
        </Field>
        <Field label="GSTIN" hint="Optional"><Input value={form.gstin} onChange={set('gstin')} maxLength={15} placeholder="29ABCDE1234F1Z5" /></Field>
      </div>
      <Field label="Your name"><Input required minLength={2} value={form.name} onChange={set('name')} /></Field>
      <Field label="Work email"><Input type="email" autoComplete="email" required value={form.email} onChange={set('email')} /></Field>
      <Field label="Password" hint="At least 8 characters"><Input type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={set('password')} /></Field>
      {error && <p className="text-sm text-rose-600">{errorMessage(error)}</p>}
      <Button type="submit" loading={isLoading} className="w-full">Start 14-day free trial</Button>
      <p className="text-center text-xs text-slate-400">No card needed. All modules included during the trial.</p>
    </form>
  );
}

// Always shows the same message, whether or not the email has an account.
function ForgotPasswordForm({ initialEmail, onBack }) {
  const [forgot, { isLoading, error, isSuccess }] = useForgotPasswordMutation();
  const [email, setEmail] = useState(initialEmail || '');
  const submit = async (e) => {
    e.preventDefault();
    try { await forgot({ email }).unwrap(); } catch { /* shown below */ }
  };
  return (
    <div>
      <h2 className="text-xl font-semibold text-slate-900">Reset your password</h2>
      {isSuccess ? (
        <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
          If an account exists for {email}, we have emailed a link to choose a new password. It works for a short time only.
        </p>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4">
          <p className="text-sm text-slate-500">Enter your work email and we'll send you a reset link.</p>
          <Field label="Email"><Input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <p className="text-sm text-rose-600">{errorMessage(error)}</p>}
          <Button type="submit" loading={isLoading} className="w-full">Send reset link</Button>
        </form>
      )}
      <p className="mt-4 text-center text-sm"><button type="button" className="font-medium text-brand-700 hover:underline" onClick={onBack}>Back to sign in</button></p>
    </div>
  );
}

export default function LoginPage() {
  const dispatch = useDispatch();
  const [login, { isLoading, error }] = useLoginMutation();
  const [form, setForm] = useState({ email: '', password: '' });
  const [mode, setMode] = useState('signin');

  const submit = async (e) => {
    e.preventDefault();
    try {
      const { data } = await login(form).unwrap();
      dispatch(sessionStarted(data));
    } catch {
      /* error is rendered below */
    }
  };

  if (mode === 'signup') {
    return (
      <div className="flex min-h-full items-center justify-center p-6">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center gap-2.5">
            <img src="/favicon.svg" alt="" className="h-8 w-8" />
            <span className="text-lg font-semibold text-slate-900">StockFlow</span>
          </div>
          <h2 className="text-xl font-semibold text-slate-900">Create your company account</h2>
          <p className="mt-1 text-sm text-slate-500">
            Already have one? <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setMode('signin')}>Sign in</button>
          </p>
          <SignUpForm onDone={(data) => dispatch(sessionStarted(data))} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full">
      <div className="hidden flex-1 flex-col justify-between bg-slate-900 p-12 text-white lg:flex">
        <div className="flex items-center gap-2.5">
          <img src="/favicon.svg" alt="" className="h-9 w-9" />
          <span className="text-lg font-semibold">StockFlow</span>
        </div>
        <div className="max-w-md">
          <h1 className="text-3xl font-semibold leading-tight">One system for every unit, without mixing a single item of stock.</h1>
          <p className="mt-4 text-slate-400">
            Purchasing, manufacturing, inter-unit transfers and sales, with unit-specific item codes and a full movement ledger behind every number.
          </p>
        </div>
        <p className="text-xs text-slate-500">Demo environment · synthetic data only</p>
      </div>

      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm">
          {mode === 'forgot' ? <ForgotPasswordForm initialEmail={form.email} onBack={() => setMode('signin')} /> : (<>
          <h2 className="text-xl font-semibold text-slate-900">Sign in</h2>
          <p className="mt-1 text-sm text-slate-500">Use your work account, or one of the demo users below.</p>

          <form onSubmit={submit} className="mt-6 space-y-4">
            <Field label="Email">
              <Input type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Password">
              <Input type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
            {error && <p className="text-sm text-rose-600">{errorMessage(error)}</p>}
            <Button type="submit" loading={isLoading} className="w-full">Sign in</Button>
            <p className="text-right text-sm">
              <button type="button" className="text-brand-700 hover:underline" onClick={() => setMode('forgot')}>Forgot password?</button>
            </p>
          </form>
          <p className="mt-4 text-center text-sm text-slate-500">
            New to StockFlow? <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setMode('signup')}>Start a free trial</button>
          </p>

          <div className="mt-8">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">Demo accounts</p>
            <div className="grid grid-cols-1 gap-1.5">
              {DEMO_ACCOUNTS.map((a) => (
                <button
                  type="button"
                  key={a.email}
                  onClick={() => setForm({ email: a.email, password: a.password })}
                  className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm hover:border-brand-500 hover:bg-brand-50"
                >
                  <span className="font-medium text-slate-700">{a.label}</span>
                  <span className="text-xs text-slate-400">{a.note}</span>
                </button>
              ))}
            </div>
          </div>
          </>)}
        </div>
      </div>
    </div>
  );
}
