/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RemotePairingPage from '@/renderer/pages/login/RemotePairingPage';

const { navigateMock, refreshMock } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/renderer/hooks/context/AuthContext', () => ({ useAuth: () => ({ refresh: refreshMock }) }));
vi.mock('@/renderer/components/layout/AppLogo', () => ({ default: () => <span /> }));

const CSRF = 'c'.repeat(43);
const REPLACEMENT_CSRF = 'n'.repeat(43);
const dom = (globalThis as typeof globalThis & { jsdom: { reconfigure: (options: { url: string }) => void } }).jsdom;

function submitCode(code = '012345') {
  const input = screen.getByRole('textbox', { name: 'login.pairingCodeLabel' });
  fireEvent.change(input, { target: { value: code } });
  fireEvent.submit(input.closest('form')!);
}

describe('remote browser pairing page', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }));
    dom.reconfigure({ url: 'http://remote.example/#/pair' });
    document.cookie = 'hqbuddy-webui-csrf=; Path=/; Max-Age=0';
    navigateMock.mockReset();
    navigateMock.mockResolvedValue(undefined);
    refreshMock.mockReset();
    refreshMock.mockResolvedValue(undefined);
    fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/auth/status') document.cookie = `hqbuddy-webui-csrf=${CSRF}; Path=/; SameSite=Strict`;
      return { ok: true };
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('offers manual six-digit entry over HTTP without automatically sending credentials', () => {
    render(
      <StrictMode>
        <RemotePairingPage />
      </StrictMode>
    );
    const input = screen.getByRole('textbox', { name: 'login.pairingCodeLabel' });

    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('maxlength', '6');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps leading zeroes and sends the code only in a CSRF-protected same-origin POST body', async () => {
    render(<RemotePairingPage />);
    submitCode();
    await waitFor(() => expect(refreshMock).toHaveBeenCalledOnce());

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/auth/status', {
      credentials: 'same-origin',
      signal: expect.any(AbortSignal),
    });
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/webui/pair', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': CSRF },
      body: JSON.stringify({ code: '012345' }),
      signal: expect.any(AbortSignal),
    });
    expect(window.location.href).toBe('http://remote.example/#/pair');
  });

  it.each(['', '12345', '1234567', 'ABC123', '１２３４５６'])(
    'rejects invalid code %j before network calls',
    async (code) => {
      render(<RemotePairingPage />);
      submitCode(code);

      expect(await screen.findByRole('alert')).toHaveTextContent('login.pairingFailed');
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it('waits for the newly paired authentication state before entering the conversation page', async () => {
    let finishRefresh!: () => void;
    refreshMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve;
        })
    );
    render(<RemotePairingPage />);
    submitCode();
    await waitFor(() => expect(refreshMock).toHaveBeenCalledOnce());
    expect(navigateMock).not.toHaveBeenCalled();

    await act(async () => finishRefresh());

    expect(navigateMock).toHaveBeenCalledWith('/guid', { replace: true });
  });

  it('refreshes authentication after the pairing response rotates the browser CSRF cookie', async () => {
    fetchMock.mockImplementationOnce(async () => {
      document.cookie = `hqbuddy-webui-csrf=${CSRF}; Path=/; SameSite=Strict`;
      return { ok: true };
    });
    fetchMock.mockImplementationOnce(async () => {
      document.cookie = `hqbuddy-webui-csrf=${REPLACEMENT_CSRF}; Path=/; SameSite=Strict`;
      return { ok: true };
    });
    let refreshedWithReplacement = false;
    refreshMock.mockImplementation(async () => {
      refreshedWithReplacement = document.cookie.includes(REPLACEMENT_CSRF);
    });
    render(<RemotePairingPage />);
    submitCode();
    await waitFor(() => expect(navigateMock).toHaveBeenCalled());

    expect(refreshedWithReplacement).toBe(true);
    expect(fetchMock.mock.calls[1][1].headers['x-csrf-token']).toBe(CSRF);
  });

  it('allows correcting a rejected code and trying again', async () => {
    fetchMock.mockImplementationOnce(async () => {
      document.cookie = `hqbuddy-webui-csrf=${CSRF}; Path=/; SameSite=Strict`;
      return { ok: true };
    });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    render(<RemotePairingPage />);
    submitCode();
    expect(await screen.findByRole('alert')).toHaveTextContent('login.pairingFailed');
    expect(navigateMock).not.toHaveBeenCalled();

    submitCode('654321');
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/guid', { replace: true }));

    expect(
      fetchMock.mock.calls
        .filter(([url]) => url === '/api/webui/pair')
        .map(([, options]) => JSON.parse(options.body).code)
    ).toEqual(['012345', '654321']);
  });

  it('does not send a code when the server fails to issue a CSRF cookie', async () => {
    fetchMock.mockResolvedValue({ ok: true });
    render(<RemotePairingPage />);
    submitCode();

    expect(await screen.findByRole('alert')).toHaveTextContent('login.pairingFailed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('explains rate limiting without entering an authenticated page', async () => {
    fetchMock.mockImplementationOnce(async () => {
      document.cookie = `hqbuddy-webui-csrf=${CSRF}; Path=/; SameSite=Strict`;
      return { ok: true };
    });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 });
    render(<RemotePairingPage />);
    submitCode();

    expect(await screen.findByRole('alert')).toHaveTextContent('login.errors.tooManyAttempts');
    expect(refreshMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('ignores duplicate submits while a pairing request is pending', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    render(<RemotePairingPage />);
    submitCode();
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'login.pairingConnecting' })).toBeDisabled();
  });

  it('does not update authentication or navigate when a pairing response arrives after unmount', async () => {
    let finishPairing!: (response: { ok: boolean }) => void;
    const pending = new Promise<{ ok: boolean }>((resolve) => {
      finishPairing = resolve;
    });
    fetchMock.mockImplementation(async (url: string) => {
      if (url === '/api/auth/status') {
        document.cookie = `hqbuddy-webui-csrf=${CSRF}; Path=/; SameSite=Strict`;
        return { ok: true };
      }
      return pending;
    });
    const view = render(<RemotePairingPage />);
    submitCode();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () => {
      finishPairing({ ok: true });
      await pending;
    });

    expect(refreshMock).not.toHaveBeenCalled();
    expect(navigateMock).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  });
});
