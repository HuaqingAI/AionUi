/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dialog, registerWebShowOpenHandler } from '@/common/adapter/ipcBridge';
import { bridge, type BridgeEventEmitter } from '@/common/platform/bridge';

const filesystem = vi.hoisted(() => ({ list: vi.fn(), info: vi.fn(), roots: vi.fn() }));

vi.mock('@/common', () => ({
  ipcBridge: {
    application: { systemInfo: { invoke: filesystem.info } },
    fs: { getFilesByDir: { invoke: filesystem.list }, getRoots: { invoke: filesystem.roots } },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

import { WebFsPicker } from '@/renderer/components/workspace/webFsPicker';

let originalElectronAPI: unknown;

beforeAll(async () => {
  originalElectronAPI = Reflect.get(window, 'electronAPI');
  Reflect.deleteProperty(window, 'electronAPI');
  await import('@/renderer/components/workspace/registerWebFsPicker');
});

beforeEach(() => {
  localStorage.clear();
  filesystem.info.mockReset().mockResolvedValue({ workDir: '/host' });
  filesystem.list.mockReset().mockResolvedValue([]);
  filesystem.roots.mockReset().mockResolvedValue({ platform: 'darwin', paths: ['/'] });
});

afterEach(() => cleanup());

afterAll(() => {
  registerWebShowOpenHandler(null);
  Object.defineProperty(window, 'electronAPI', { value: originalElectronAPI, writable: true, configurable: true });
});

describe('WebFsPicker startup registration', () => {
  it('keeps the picker inside a narrow WebUI viewport', async () => {
    render(<WebFsPicker options={{ properties: ['openDirectory'] }} onDone={vi.fn()} />);

    const pickerDialog = await screen.findByRole('dialog');
    const modal = pickerDialog.closest<HTMLElement>('.arco-modal');

    expect(modal?.style.width).toBe('calc(100vw - 32px)');
    expect(modal?.style.maxWidth).toBe('640px');
  });

  it('opens the registered server picker through the real dialog adapter and returns selected paths', async () => {
    filesystem.list.mockResolvedValue([{ name: 'report.pdf', full_path: '/host/report.pdf', is_dir: false }]);
    let selection!: Promise<string[] | undefined>;
    await act(async () => {
      selection = dialog.showOpen.invoke({ properties: ['openFile', 'multiSelections'], defaultPath: '/host' });
    });

    fireEvent.click(await screen.findByText('report.pdf'));
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    let selectedPaths: string[] | undefined;
    await act(async () => {
      selectedPaths = await selection;
    });

    expect(selectedPaths).toEqual(['/host/report.pdf']);
    expect(filesystem.list).toHaveBeenCalledWith({ dir: '/host', root: '/host' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('allows cancelling the registered picker after the server directory cannot be loaded', async () => {
    filesystem.list.mockRejectedValue(new Error('Directory unavailable'));
    let selection!: Promise<string[] | undefined>;
    await act(async () => {
      selection = dialog.showOpen.invoke({ properties: ['openFile'], defaultPath: '/unavailable' });
    });
    expect(await screen.findByText('Cannot open this directory')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    let selectedPaths: string[] | undefined;
    await act(async () => {
      selectedPaths = await selection;
    });

    expect(selectedPaths).toBeUndefined();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('selects ZIP archives through the hosted WebUI picker without allowing a directory as the result', async () => {
    filesystem.list.mockResolvedValue([
      { name: 'skills.ZIP', full_path: '/host/skills.ZIP', is_dir: false },
      { name: 'notes.txt', full_path: '/host/notes.txt', is_dir: false },
      { name: 'subfolder', full_path: '/host/subfolder', is_dir: true },
    ]);
    const onDone = vi.fn();
    render(
      <WebFsPicker
        options={{
          properties: ['openFile'],
          filters: [{ name: 'ZIP archives', extensions: ['zip'] }],
          defaultPath: '/host',
        }}
        onDone={onDone}
      />
    );

    const archive = await screen.findByText('skills.ZIP');
    expect(screen.queryByText('notes.txt')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    fireEvent.click(archive);
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(['/host/skills.ZIP']));
  });

  it.each([
    {
      platform: 'win32',
      workDir: 'C:\\Users\\huaqi\\.bmad',
      cachedDir: 'D:\\reports',
      roots: ['C:\\', 'D:\\'],
      rootEntry: 'C:\\',
      initialPath: '',
      listCalls: [],
    },
    {
      platform: 'darwin',
      workDir: '/Users/huaqi/.bmad',
      cachedDir: '/Users/huaqi/reports',
      roots: ['/'],
      rootEntry: 'Users',
      initialPath: '/',
      listCalls: [[{ dir: '/', root: '/' }]],
    },
  ])('starts adding files at the server root on $platform despite a previously visited directory', async (host) => {
    localStorage.setItem('aionui:web-fs-picker:last-dir', host.cachedDir);
    filesystem.info.mockResolvedValue({ workDir: host.workDir, platform: host.platform });
    filesystem.roots.mockResolvedValue({ platform: host.platform, paths: host.roots });
    filesystem.list.mockResolvedValue([{ name: 'Users', full_path: '/Users', is_dir: true }]);
    render(<WebFsPicker options={{ properties: ['openFile', 'multiSelections'] }} onDone={vi.fn()} />);

    await screen.findByText(host.rootEntry);

    expect(screen.getByRole('textbox')).toHaveValue(host.initialPath);
    expect(filesystem.list.mock.calls).toEqual(host.listCalls);
  });

  it('walks Windows parents one level at a time and switches drives above a drive root', async () => {
    filesystem.info.mockResolvedValue({ workDir: 'C:\\Users\\huaqi\\.bmad', platform: 'win32' });
    filesystem.roots.mockResolvedValue({ platform: 'win32', paths: ['C:\\', 'D:\\'] });
    filesystem.list.mockImplementation(async ({ dir }: { dir: string }) =>
      dir === 'D:\\' ? [{ name: 'report.txt', full_path: 'D:\\report.txt', is_dir: false }] : []
    );
    const onDone = vi.fn();
    render(
      <WebFsPicker options={{ properties: ['openFile'], defaultPath: 'C:\\Users\\huaqi\\.bmad' }} onDone={onDone} />
    );
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('C:\\Users\\huaqi\\.bmad'));

    for (const parent of ['C:\\Users\\huaqi', 'C:\\Users', 'C:\\']) {
      fireEvent.click(screen.getByRole('button', { name: 'Up' }));
      // Navigation must finish before the next parent can be requested.
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(parent));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Up' }));
    fireEvent.click(await screen.findByText('D:\\'));
    fireEvent.click(await screen.findByText('report.txt'));
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(['D:\\report.txt']));
    expect(filesystem.list.mock.calls.map(([request]) => request.dir)).toEqual([
      'C:\\Users\\huaqi\\.bmad',
      'C:\\Users\\huaqi',
      'C:\\Users',
      'C:\\',
      'D:\\',
    ]);
  });

  it('opens the drive list for an old Windows slash root and requires choosing an actual directory', async () => {
    localStorage.setItem('aionui:web-fs-picker:last-dir', '/');
    filesystem.roots.mockResolvedValue({ platform: 'win32', paths: ['C:\\', 'E:\\'] });
    render(<WebFsPicker options={{ properties: ['openDirectory'] }} onDone={vi.fn()} />);

    await screen.findByText('E:\\');
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'This PC');
    expect(screen.getByRole('button', { name: 'Up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    expect(filesystem.list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('C:\\'));

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('C:\\'));
    expect(screen.getByRole('button', { name: 'OK' })).toBeEnabled();
  });

  it('continues browsing the real slash root on a macOS host', async () => {
    filesystem.info.mockResolvedValue({ workDir: '/Users/huaqi', platform: 'darwin' });
    render(<WebFsPicker options={{ properties: ['openDirectory'] }} onDone={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('/Users/huaqi'));

    fireEvent.click(screen.getByRole('button', { name: 'Up' }));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('/Users'));
    fireEvent.click(screen.getByRole('button', { name: 'Up' }));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('/'));

    expect(filesystem.list).toHaveBeenLastCalledWith({ dir: '/', root: '/' });
    expect(screen.getByRole('button', { name: 'Up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'OK' })).toBeEnabled();
  });

  it('shows a failed drive enumeration without presenting slash as a Windows drive', async () => {
    filesystem.roots.mockRejectedValue(new Error('Desktop unavailable'));
    render(<WebFsPicker options={{ properties: ['openDirectory'], defaultPath: '/' }} onDone={vi.fn()} />);

    expect(await screen.findByText('Cannot open this directory')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    expect(filesystem.list).not.toHaveBeenCalled();
  });

  it('keeps Electron on the native provider even after the Web picker has been registered', async () => {
    let receiver: BridgeEventEmitter | undefined;
    bridge.adapter({
      emit: (name, data) => receiver?.emit(name, data),
      on: (emitter) => {
        receiver = emitter;
      },
    });
    const nativeHandler = vi.fn(async () => ['/native/report.pdf']);
    const dispose = dialog.showOpen.provider(nativeHandler);
    Object.defineProperty(window, 'electronAPI', { value: originalElectronAPI, writable: true, configurable: true });
    try {
      expect(await dialog.showOpen.invoke({ properties: ['openFile'] })).toEqual(['/native/report.pdf']);
      expect(nativeHandler).toHaveBeenCalledWith({ properties: ['openFile'] });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      dispose();
      Reflect.deleteProperty(window, 'electronAPI');
      bridge.adapter({ emit: () => undefined, on: () => undefined });
    }
  });
});
