/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 *
 * Regression tests for upload authentication, error propagation and lifecycle.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { abortUpload, abortUploads, trackUpload, useUploadState } from '@/renderer/hooks/file/useUploadState';
import { FileService, uploadFileViaHttp } from '@/renderer/services/FileService';
import { collectChatFileRefs } from '@/renderer/utils/file/messageFiles';

const REMOTE_CSRF = 'c'.repeat(43);
const MANAGED_PATH = 'C:/Temp/aionui/general/report.pdf';

class UploadRequest {
  static instances: UploadRequest[] = [];
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body?: FormData;
  status = 0;
  statusText = '';
  responseText = '';
  private listeners: Record<string, () => void> = {};
  private progress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void;
  upload = {
    addEventListener: (
      _name: string,
      listener: (event: { lengthComputable: boolean; loaded: number; total: number }) => void
    ) => {
      this.progress = listener;
    },
  };

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }

  addEventListener(name: string, listener: () => void): void {
    this.listeners[name] = listener;
  }

  send(body: FormData): void {
    this.body = body;
    UploadRequest.instances.push(this);
  }

  respond(status: number, body: string, statusText = ''): void {
    this.status = status;
    this.statusText = statusText;
    this.responseText = body;
    this.listeners.load?.();
  }

  completeUpload(): void {
    if (this.url.startsWith('/') && this.headers['x-csrf-token'] !== REMOTE_CSRF) {
      this.respond(401, JSON.stringify({ success: false, code: 'REMOTE_AUTH_REQUIRED' }), 'Unauthorized');
      return;
    }
    this.respond(200, JSON.stringify({ success: true, data: MANAGED_PATH }));
  }

  reportProgress(loaded: number, total: number): void {
    this.progress?.({ lengthComputable: true, loaded, total });
  }

  failNetwork(): void {
    this.listeners.error?.();
  }

  abort = vi.fn(() => this.listeners.abort?.());
}

function UploadStatus() {
  const { activeCount, overallPercent, isUploading } = useUploadState();
  return createElement('output', null, `${activeCount}:${overallPercent}:${isUploading}`);
}

describe('useUploadState abort wiring', () => {
  it('invokes onAbort exactly once when abortUpload is called', () => {
    const onAbort = vi.fn();
    const tracker = trackUpload(100, { source: 'sendbox', name: 'a.txt', onAbort });

    abortUpload(tracker.id);
    abortUpload(tracker.id); // second call must be a no-op

    expect(onAbort).toHaveBeenCalledTimes(1);

    // Cleanup so the store is empty between tests.
    tracker.finish();
  });

  it('tracker.abort() reaches the registered onAbort handler', () => {
    const onAbort = vi.fn();
    const tracker = trackUpload(100, { source: 'sendbox', name: 'b.txt', onAbort });

    tracker.abort();

    expect(onAbort).toHaveBeenCalledTimes(1);
    tracker.finish();
  });

  it('abortUploads with exceptConversationId only aborts uploads bound to other conversations', () => {
    const onAbortKept = vi.fn();
    const onAbortDropped = vi.fn();
    const onAbortUnbound = vi.fn();

    const kept = trackUpload(10, {
      source: 'sendbox',
      name: 'keep.txt',
      conversationId: 'cur',
      onAbort: onAbortKept,
    });
    const dropped = trackUpload(10, {
      source: 'sendbox',
      name: 'drop.txt',
      conversationId: 'old',
      onAbort: onAbortDropped,
    });
    const unbound = trackUpload(10, {
      source: 'sendbox',
      name: 'unbound.txt',
      onAbort: onAbortUnbound,
    });

    abortUploads({ source: 'sendbox', exceptConversationId: 'cur' });

    expect(onAbortKept).not.toHaveBeenCalled();
    expect(onAbortDropped).toHaveBeenCalledTimes(1);
    expect(onAbortUnbound).toHaveBeenCalledTimes(1); // unbound != 'cur', so it is aborted

    kept.finish();
    dropped.finish();
    unbound.finish();
  });

  it('abortUploads scoped by source only affects matching uploads', () => {
    const onAbortSendbox = vi.fn();
    const onAbortWorkspace = vi.fn();

    const sendbox = trackUpload(10, { source: 'sendbox', onAbort: onAbortSendbox });
    const workspace = trackUpload(10, { source: 'workspace', onAbort: onAbortWorkspace });

    abortUploads({ source: 'sendbox' });

    expect(onAbortSendbox).toHaveBeenCalledTimes(1);
    expect(onAbortWorkspace).not.toHaveBeenCalled();

    sendbox.finish();
    workspace.finish();
  });
});

describe('authenticated file uploads', () => {
  beforeEach(() => {
    UploadRequest.instances = [];
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { cookie: `hqbuddy-webui-csrf=${REMOTE_CSRF}` });
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    abortUploads();
    await Promise.resolve();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uploads the original file as multipart using the paired browser CSRF token', async () => {
    const file = new File(['report'], 'report.pdf', { type: 'application/pdf' });
    const pending = uploadFileViaHttp(file);
    const request = UploadRequest.instances[0];

    expect({ method: request.method, url: request.url, headers: request.headers }).toEqual({
      method: 'POST',
      url: '/api/fs/upload',
      headers: { 'x-csrf-token': REMOTE_CSRF },
    });
    expect(request.body?.get('file')).toBe(file);
    expect(request.body?.get('file_name')).toBeNull();
    request.completeUpload();

    await expect(pending).resolves.toBe(MANAGED_PATH);
  });

  it('keeps uploaded paths available to the chat while finishing progress tracking', async () => {
    const files = [new File(['report'], 'report.pdf', { type: 'application/pdf' })] as unknown as FileList;
    const pending = FileService.processDroppedFiles(files);
    const request = UploadRequest.instances[0];

    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>1:0:true</output>');
    request.reportProgress(3, 6);
    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>1:50:true</output>');
    request.completeUpload();
    const processed = await pending;

    expect(
      collectChatFileRefs(
        processed.map((file) => file.path),
        []
      )
    ).toEqual([{ kind: 'upload', path: MANAGED_PATH }]);
    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>0:0:false</output>');
  });

  it('rejects missing browser authentication instead of returning an empty attachment list', async () => {
    vi.stubGlobal('document', { cookie: '' });
    const files = [new File(['report'], 'report.pdf')] as unknown as FileList;
    const pending = FileService.processDroppedFiles(files);
    UploadRequest.instances[0].completeUpload();

    await expect(pending).rejects.toThrow('Upload failed: 401 Unauthorized');
    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>0:0:false</output>');
  });

  it.each([
    { name: 'network failure', status: 0, body: '', error: 'Upload failed: network error' },
    { name: 'oversized upload', status: 413, body: '', error: 'FILE_TOO_LARGE' },
    { name: 'server failure', status: 500, body: '', error: 'Upload failed: 500' },
    {
      name: 'unsuccessful response',
      status: 200,
      body: '{"success":false}',
      error: 'Upload failed: server returned unsuccessful response',
    },
    { name: 'malformed response', status: 200, body: '{invalid', error: 'Upload failed: invalid server response' },
  ])('propagates $name and clears upload tracking', async ({ status, body, error }) => {
    const files = [new File(['report'], 'report.pdf')] as unknown as FileList;
    const pending = FileService.processDroppedFiles(files);
    const request = UploadRequest.instances[0];
    if (status === 0) request.failNetwork();
    else request.respond(status, body);

    await expect(pending).rejects.toThrow(error);
    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>0:0:false</output>');
  });

  it('silently skips an upload cancelled by the user and clears its tracking', async () => {
    const files = [new File(['report'], 'report.pdf')] as unknown as FileList;
    const pending = FileService.processDroppedFiles(files);
    abortUploads({ source: 'sendbox', conversationId: null });

    await expect(pending).resolves.toEqual([]);
    expect(console.error).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(createElement(UploadStatus))).toBe('<output>0:0:false</output>');
  });

  it('keeps remote browser credentials out of desktop backend uploads', async () => {
    vi.stubGlobal('window', { __backendPort: 38427 });
    const pending = uploadFileViaHttp(new File(['report'], 'report.pdf'));
    const request = UploadRequest.instances[0];
    expect({ url: request.url, headers: request.headers }).toEqual({
      url: 'http://127.0.0.1:38427/api/fs/upload',
      headers: {},
    });
    request.completeUpload();

    await expect(pending).resolves.toBe(MANAGED_PATH);
  });
});
