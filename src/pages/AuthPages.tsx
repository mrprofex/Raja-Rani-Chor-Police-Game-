import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { BrandCrownIcon, RoyalButton } from '../components/RoyalPrimitives';
import type { AppRoute } from '../components/Navbar';

function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center bg-[#060b16] px-3 py-8 sm:px-4 sm:py-12">
      <div className="w-full max-w-md rounded-2xl border border-[#d4af37]/30 bg-[#0b1324] p-5 sm:p-8 shadow-2xl">
        <div className="mb-6 text-center">
          <BrandCrownIcon className="mx-auto mb-3 h-9 w-9" />
          <h1 className="font-royal text-2xl font-bold text-[#f5c84c]">{title}</h1>
          <p className="mt-1.5 text-sm text-[#cbb98a]">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

function GoogleButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="flex min-h-[44px] w-full items-center justify-center gap-3 rounded-lg border border-[#d4af37]/30 bg-[#111b30] px-4 py-2.5 text-sm font-semibold text-[#fff6dc] transition-colors hover:border-[#f5c84c] hover:bg-[#172440] disabled:opacity-50 cursor-pointer"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
        <path
          fill="#EA4335"
          d="M12 10.2v3.9h5.5c-.2 1.2-1.4 3.6-5.5 3.6-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3 14.7 2 12 2 6.5 2 2 6.5 2 12s4.5 10 10 10c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.3-.2-2H12z"
        />
      </svg>
      <span>Continue with Google</span>
    </button>
  );
}

export function LoginPage({
  onNavigate,
  onSuccess,
}: {
  onNavigate: (route: AppRoute) => void;
  onSuccess: () => void;
}) {
  const { loginWithEmail, loginWithGoogle } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await loginWithEmail(email, password);
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError('');
    setLoading(true);
    try {
      await loginWithGoogle();
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Welcome Back" subtitle="Sign in to enter your private royal rooms">
      {error && (
        <div className="mb-4 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
          {error}
        </div>
      )}

      <GoogleButton onClick={handleGoogle} loading={loading} />

      <div className="my-5 flex items-center gap-3 text-xs text-[#8a7c5a]">
        <div className="h-px flex-1 bg-[#d4af37]/20" />
        <span>or use email</span>
        <div className="h-px flex-1 bg-[#d4af37]/20" />
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Email Address</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
          />
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <label className="text-xs font-medium text-[#e8d9b5]">Password</label>
            <button
              type="button"
              onClick={() => onNavigate('forgot')}
              className="text-xs text-[#f5c84c] hover:underline cursor-pointer"
            >
              Forgot password?
            </button>
          </div>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
            className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
          />
        </div>
        <RoyalButton type="submit" className="w-full" loading={loading}>
          Sign In
        </RoyalButton>
      </form>

      <p className="mt-5 text-center text-xs text-[#cbb98a]">
        New to the royal table?{' '}
        <button
          type="button"
          onClick={() => onNavigate('register')}
          className="font-semibold text-[#f5c84c] hover:underline cursor-pointer"
        >
          Create account
        </button>
      </p>
    </AuthShell>
  );
}

export function RegisterPage({
  onNavigate,
  onSuccess,
}: {
  onNavigate: (route: AppRoute) => void;
  onSuccess: () => void;
}) {
  const { registerWithEmail, loginWithGoogle } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (displayName.trim().length < 2) {
      setError('Display name must be at least 2 characters.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setLoading(true);
    try {
      await registerWithEmail(displayName.trim(), email, password);
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleGoogle = async () => {
    setError('');
    setLoading(true);
    try {
      await loginWithGoogle();
      onSuccess();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell title="Create Account" subtitle="Join private rooms and track your royal stats">
      {error && (
        <div className="mb-4 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
          {error}
        </div>
      )}

      <GoogleButton onClick={handleGoogle} loading={loading} />

      <div className="my-5 flex items-center gap-3 text-xs text-[#8a7c5a]">
        <div className="h-px flex-1 bg-[#d4af37]/20" />
        <span>or register with email</span>
        <div className="h-px flex-1 bg-[#d4af37]/20" />
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Display Name</label>
          <input
            type="text"
            required
            minLength={2}
            maxLength={40}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. Vivek"
            className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Email Address</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
          />
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Password</label>
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Minimum 6 characters"
            className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
          />
        </div>
        <RoyalButton type="submit" className="w-full" loading={loading}>
          Create Account
        </RoyalButton>
      </form>

      <p className="mt-5 text-center text-xs text-[#cbb98a]">
        Already have an account?{' '}
        <button
          type="button"
          onClick={() => onNavigate('login')}
          className="font-semibold text-[#f5c84c] hover:underline cursor-pointer"
        >
          Sign in
        </button>
      </p>
    </AuthShell>
  );
}

export function ForgotPasswordPage({ onNavigate }: { onNavigate: (route: AppRoute) => void }) {
  const [email, setEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [stage, setStage] = useState<'request' | 'reset' | 'done'>('request');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string; resetToken?: string }>(
        '/api/auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ email }),
        }
      );
      setNotice(res.message);
      if (res.resetToken) {
        setResetToken(res.resetToken);
        setStage('reset');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      setNotice(res.message);
      setStage('done');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      title="Reset Password"
      subtitle="Recover access to your email and password account"
    >
      {error && (
        <div className="mb-4 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-4 rounded-lg border border-[#10b981]/40 bg-[#062e23]/70 px-3.5 py-2.5 text-xs text-[#a7f3d0]">
          {notice}
        </div>
      )}

      {stage === 'request' && (
        <form onSubmit={handleRequest} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Account Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
            />
          </div>
          <RoyalButton type="submit" className="w-full" loading={loading}>
            Send Reset Instructions
          </RoyalButton>
        </form>
      )}

      {stage === 'reset' && (
        <form onSubmit={handleReset} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Reset Token</label>
            <input
              type="text"
              required
              value={resetToken}
              onChange={(e) => setResetToken(e.target.value)}
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 font-mono text-xs text-[#fff6dc] focus:border-[#f5c84c] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">New Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] focus:border-[#f5c84c] focus:outline-none"
            />
          </div>
          <RoyalButton type="submit" className="w-full" loading={loading}>
            Update Password
          </RoyalButton>
        </form>
      )}

      {stage === 'done' && (
        <RoyalButton className="w-full" onClick={() => onNavigate('login')}>
          Return to Sign In
        </RoyalButton>
      )}

      <p className="mt-5 text-center text-xs text-[#cbb98a]">
        <button
          type="button"
          onClick={() => onNavigate('login')}
          className="text-[#f5c84c] hover:underline cursor-pointer"
        >
          Back to Sign In
        </button>
      </p>
    </AuthShell>
  );
}
