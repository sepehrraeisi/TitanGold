import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { AppProvider, useAppContext } from '../../../context/AppContext.tsx';
import { checkSessionStorage } from '../../../services/api-auth.ts';
import { checkSession } from '../../../services/api.ts';

function Probe() {
  const { user } = useAppContext();
  return <div>{user ? `${user.id}:${user.role}` : 'anonymous'}</div>;
}

describe('AppContext session restore', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('refuses tokenless titan_user restore', async () => {
    sessionStorage.setItem('titan_user', JSON.stringify({
      id: 'dev-user-auto',
      name: 'Development User',
      email: 'dev@local.dev',
      username: 'dev',
      role: 'Admin',
    }));
    const restored = await checkSessionStorage();
    expect(restored).toBeNull();
    expect(sessionStorage.getItem('titan_user')).toBeNull();
    const viaApi = await checkSession();
    expect(viaApi).toBeNull();
    const { getByText } = render(
      <AppProvider>
        <Probe />
      </AppProvider>,
    );
    await waitFor(() => {
      expect(getByText('anonymous')).toBeTruthy();
    });
  });

  it('refuses mock restore without a backend-validated session', async () => {
    sessionStorage.setItem('titan_token', 'dev-token-1');
    sessionStorage.setItem('titan_user', JSON.stringify({
      id: 'dev-user-auto',
      name: 'Development User',
      email: 'dev@local.dev',
      username: 'dev',
      role: 'Admin',
    }));
    const restored = await checkSessionStorage();
    expect(restored).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('restores a user only after backend validation succeeds', async () => {
    sessionStorage.setItem('titan_token', 'real-token');
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/me')) {
        return new Response(JSON.stringify({
          id: 'owner-42',
          username: 'owner',
          email: 'owner@example.test',
          full_name: 'Owner',
          role: 'admin',
        }), { status: 200 });
      }
      if (url.includes('/tecp/observation')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    const restored = await checkSessionStorage();
    expect(restored?.id).toBe('owner-42');
    expect(restored?.role).toBe('Admin');
  });

  it('clears storage when the live session is invalid', async () => {
    sessionStorage.setItem('titan_token', 'real-token');
    sessionStorage.setItem('titan_user', JSON.stringify({ id: 'stale', role: 'Admin' }));
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/me')) {
        return new Response(JSON.stringify({
          id: 'owner-42',
          username: 'owner',
          email: 'owner@example.test',
          role: 'admin',
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'SESSION_INVALID' }), { status: 401 });
    });
    const restored = await checkSessionStorage();
    expect(restored).toBeNull();
    expect(sessionStorage.getItem('titan_token')).toBeNull();
  });
});
