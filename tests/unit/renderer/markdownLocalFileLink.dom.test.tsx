/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Image, Message } from '@arco-design/web-react';
import MarkdownView from '@/renderer/components/Markdown';
import { ConversationProvider } from '@/renderer/hooks/context/ConversationContext';

const copyTextMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const getImageBase64Mock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const openExternalUrlMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const previewContextMock = vi.hoisted(() => vi.fn<() => { openBrowserTab: (url: string) => void } | null>(() => null));

vi.mock('@/common', () => ({
  ipcBridge: {
    fs: {
      getImageBase64: { invoke: getImageBase64Mock },
    },
  },
}));

vi.mock('@/renderer/components/Markdown/ShadowView', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/renderer/components/Markdown/CodeBlock', () => ({
  __esModule: true,
  default: ({ children, className }: { children?: React.ReactNode; className?: string }) => (
    <code className={className}>{children}</code>
  ),
}));

vi.mock('@/renderer/utils/chat/latexDelimiters', () => ({
  convertLatexDelimiters: (text: string) => text,
}));

vi.mock('@/renderer/utils/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/renderer/utils/platform')>()),
  openExternalUrl: openExternalUrlMock,
}));

vi.mock('@/renderer/pages/conversation/Preview/context/PreviewContext', () => ({
  useOptionalPreviewContext: previewContextMock,
}));

vi.mock('@/renderer/utils/ui/clipboard', () => ({
  copyText: copyTextMock,
}));

vi.mock('@arco-design/web-react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arco-design/web-react')>();
  return {
    ...actual,
    Button: ({
      children,
      icon,
      ...props
    }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode }) => (
      <button type='button' {...props}>
        {icon}
        {children}
      </button>
    ),
    Message: {
      error: vi.fn(),
    },
    Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  };
});

vi.mock('@icon-park/react', () => ({
  Copy: () => <span data-testid='copy-icon' />,
  LoadingTwo: () => <span data-testid='loading-icon' />,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      options?.defaultValue ?? (key === 'preview.preview' ? 'Preview image' : key),
  }),
}));

describe('MarkdownView local file links', () => {
  beforeEach(() => {
    copyTextMock.mockClear();
  });

  it('keeps remote skill instructions from reading local files or rendering HTML even when HTML is requested', () => {
    getImageBase64Mock.mockClear();
    const onLocalFileLink = vi.fn();
    const { container } = render(
      <MarkdownView remoteOnly allowHtml onLocalFileLink={onLocalFileLink}>
        {
          '[private](file:///C:/private.txt) [relative](scripts/run.py)\n\n![private image](C:/secret.png)\n\n<iframe src="https://example.test"></iframe><script>alert(1)</script>'
        }
      </MarkdownView>
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(container.querySelector('iframe, script, img')).toBeNull();
    expect(getImageBase64Mock).not.toHaveBeenCalled();
    expect(onLocalFileLink).not.toHaveBeenCalled();
  });

  it('allows only ordinary HTTP links in remote skill instructions', async () => {
    openExternalUrlMock.mockClear();
    render(
      <MarkdownView remoteOnly>
        {'[website](https://example.test/skill) [command](vscode://file/private) [unsafe](javascript:alert(1))'}
      </MarkdownView>
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]);
    await waitFor(() => expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.test/skill'));
  });

  it('never routes uppercase HTTPS images through the local file loader in remote mode', () => {
    getImageBase64Mock.mockClear();
    render(<MarkdownView remoteOnly>{'![public diagram](HTTPS://example.test/diagram.png)'}</MarkdownView>);

    expect(screen.getByRole('img', { name: 'public diagram' })).toBeInTheDocument();
    expect(getImageBase64Mock).not.toHaveBeenCalled();
  });

  it('keeps remote diagram code as text instead of entering rich previews', () => {
    const { container } = render(<MarkdownView remoteOnly>{'```mermaid\ngraph LR\nA-->B\n```'}</MarkdownView>);

    expect(container.querySelector('code')).toHaveClass('language-text');
    expect(container.querySelector('code')).toHaveTextContent('A-->B');
  });

  it('renders local file links as app controls instead of browser anchors', () => {
    const onLocalFileLink = vi.fn();

    render(
      <MarkdownView onLocalFileLink={onLocalFileLink}>
        {'[report.xlsx](/C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx)'}
      </MarkdownView>
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'report.xlsx' }));
    expect(onLocalFileLink).toHaveBeenCalledWith(
      'C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx',
      expect.objectContaining({
        filePath: 'C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx',
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copyTextMock).toHaveBeenCalledWith('C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx');
  });

  it('renders line references as file chips and copies the full reference', () => {
    const onLocalFileLink = vi.fn();

    render(
      <MarkdownView onLocalFileLink={onLocalFileLink}>
        {'[2026-06-19.log](C:/Users/Administrator/AppData/Roaming/AionUi/logs/2026-06-19.log:1421)'}
      </MarkdownView>
    );

    const fileButton = screen.getByRole('button', { name: /2026-06-19\.log\s+L1421/ });
    fireEvent.click(fileButton);

    expect(onLocalFileLink).toHaveBeenCalledWith(
      'C:/Users/Administrator/AppData/Roaming/AionUi/logs/2026-06-19.log',
      expect.objectContaining({
        filePath: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/2026-06-19.log',
        rawReference: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/2026-06-19.log:1421',
        line: 1421,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copyTextMock).toHaveBeenCalledWith('C:/Users/Administrator/AppData/Roaming/AionUi/logs/2026-06-19.log:1421');
  });

  it('renders line and column references as file chips and copies the full reference', () => {
    const onLocalFileLink = vi.fn();

    render(
      <MarkdownView onLocalFileLink={onLocalFileLink}>
        {'[app.log](C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7)'}
      </MarkdownView>
    );

    const fileButton = screen.getByRole('button', { name: /app\.log\s+L1421:7/ });
    fireEvent.click(fileButton);

    expect(onLocalFileLink).toHaveBeenCalledWith(
      'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log',
      expect.objectContaining({
        filePath: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log',
        rawReference: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7',
        line: 1421,
        column: 7,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copyTextMock).toHaveBeenCalledWith('C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7');
  });

  it('renders hash range references as file chips and copies normalized local references', () => {
    const onLocalFileLink = vi.fn();

    render(
      <MarkdownView onLocalFileLink={onLocalFileLink}>
        {'[user.js 1-260行](/Users/demo/project/user.js#L1-L260)'}
      </MarkdownView>
    );

    expect(screen.queryByRole('link', { name: /user\.js/ })).not.toBeInTheDocument();

    const fileButton = screen.getByRole('button', { name: /user\.js 1-260行\s+L1-L260/ });
    fireEvent.click(fileButton);

    expect(onLocalFileLink).toHaveBeenCalledWith(
      '/Users/demo/project/user.js',
      expect.objectContaining({
        filePath: '/Users/demo/project/user.js',
        rawReference: '/Users/demo/project/user.js#L1-L260',
        line: 1,
        endLine: 260,
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copyTextMock).toHaveBeenCalledWith('/Users/demo/project/user.js#L1-L260');
  });

  it('does not render a no-op open button when no local file handler is provided', () => {
    render(<MarkdownView>{'[report.xlsx](/C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx)'}</MarkdownView>);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'report.xlsx' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copyTextMock).toHaveBeenCalledWith('C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx');
  });

  it('keeps ordinary http links as browser anchors', () => {
    render(<MarkdownView>{'[docs](https://aionui.com/docs)'}</MarkdownView>);

    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://aionui.com/docs');
  });

  it('keeps http hash links as browser anchors', () => {
    render(<MarkdownView>{'[docs](https://aionui.com/docs#L10)'}</MarkdownView>);

    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://aionui.com/docs#L10');
  });

  it('adds empty alt text to external raw HTML images without alt text', () => {
    const { container } = render(
      <MarkdownView allowHtml>{'<img src="https://example.com/generated.png" />'}</MarkdownView>
    );

    const image = container.querySelector('img');
    expect(image).toHaveAttribute('src', 'https://example.com/generated.png');
    expect(image).toHaveAttribute('alt', '');
  });
});

describe('MarkdownView workspace file downloads', () => {
  const createObjectURL = vi.fn(() => 'blob:workspace-file');
  const revokeObjectURL = vi.fn();
  let downloads: HTMLAnchorElement[];

  beforeEach(() => {
    downloads = [];
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    getImageBase64Mock.mockReset().mockResolvedValue('data:application/octet-stream;base64,AQID');
    openExternalUrlMock.mockReset().mockResolvedValue(undefined);
    previewContextMock.mockReset().mockReturnValue(null);
    vi.mocked(Message.error).mockClear();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      }
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    previewContextMock.mockReturnValue(null);
  });

  it.each([
    {
      href: 'sandbox:/mnt/data/20261221_需求预测项目汇报.pptx',
      workspace: 'C:\\workspace\\demo',
      path: 'C:/workspace/demo/20261221_需求预测项目汇报.pptx',
      name: '20261221_需求预测项目汇报.pptx',
    },
    {
      href: '/mnt/data/20261221_需求预测项目汇报.pptx',
      workspace: '/workspace/demo',
      path: '/workspace/demo/20261221_需求预测项目汇报.pptx',
      name: '20261221_需求预测项目汇报.pptx',
    },
    {
      href: 'C:/workspace/demo/report.pptx',
      workspace: 'C:\\workspace\\demo',
      path: 'C:/workspace/demo/report.pptx',
      name: 'report.pptx',
    },
    {
      href: 'file:///workspace/demo/report.pptx',
      workspace: '/workspace/demo',
      path: '/workspace/demo/report.pptx',
      name: 'report.pptx',
    },
    {
      href: 'cute_blue_robot_avatar.png',
      workspace: 'C:\\workspace\\demo',
      path: 'C:/workspace/demo/cute_blue_robot_avatar.png',
      name: 'cute_blue_robot_avatar.png',
    },
    {
      href: './output/%E6%96%87%E6%A1%A3%20final.docx',
      workspace: '/workspace/demo',
      path: '/workspace/demo/output/文档 final.docx',
      name: '文档 final.docx',
    },
  ])(
    'downloads $href from the conversation workspace with its original filename',
    async ({ href, workspace, path, name }) => {
      render(
        <ConversationProvider value={{ conversation_id: 'conv-1', workspace, type: 'acp' }}>
          <MarkdownView>{`[Download original](${href})`}</MarkdownView>
        </ConversationProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Download original' }));

      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(getImageBase64Mock).toHaveBeenCalledWith({ path, workspace });
      expect(downloads[0]).toMatchObject({ download: name, href: 'blob:workspace-file' });
    }
  );

  it.each([null, new Error('File read failed')])(
    'reports an unreadable workspace file without starting a download (%s)',
    async (result) => {
      if (result instanceof Error) getImageBase64Mock.mockRejectedValueOnce(result);
      else getImageBase64Mock.mockResolvedValueOnce(result);
      render(
        <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
          <MarkdownView>{'[Download document](./missing.docx)'}</MarkdownView>
        </ConversationProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Download document' }));

      await waitFor(() => expect(Message.error).toHaveBeenCalledWith('messages.downloadFailed'));
      expect(downloads).toHaveLength(0);
    }
  );

  it.each(['http://example.com/poster.png', 'https://example.com/report.docx'])(
    'opens %s externally without reading a workspace file',
    async (href) => {
      render(
        <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
          <MarkdownView>{`[Online file](${href})`}</MarkdownView>
        </ConversationProvider>
      );

      fireEvent.click(screen.getByRole('link', { name: 'Online file' }));

      await waitFor(() => expect(openExternalUrlMock).toHaveBeenCalledWith(href));
      expect(getImageBase64Mock).not.toHaveBeenCalled();
      expect(downloads).toHaveLength(0);
    }
  );

  it.each(['http://example.com/news?id=1#article', 'https://example.com/news?id=1#article'])(
    'opens %s in a new browser tab on WebUI even when a preview panel is available',
    async (href) => {
      vi.stubGlobal('electronAPI', undefined);
      const { openExternalUrl } =
        await vi.importActual<typeof import('@/renderer/utils/platform')>('@/renderer/utils/platform');
      openExternalUrlMock.mockImplementationOnce(openExternalUrl);
      const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null);
      const openBrowserTab = vi.fn();
      previewContextMock.mockReturnValue({ openBrowserTab });
      render(
        <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
          <MarkdownView>{`[News](${href})`}</MarkdownView>
        </ConversationProvider>
      );

      fireEvent.click(screen.getByRole('link', { name: 'News' }));

      expect(windowOpen).toHaveBeenCalledExactlyOnceWith(href, '_blank', 'noopener,noreferrer');
      expect(openBrowserTab).not.toHaveBeenCalled();
      expect(getImageBase64Mock).not.toHaveBeenCalled();
    }
  );

  it('keeps HTTP links in the built-in browser on Electron when a preview panel is available', () => {
    const openBrowserTab = vi.fn();
    previewContextMock.mockReturnValue({ openBrowserTab });
    render(
      <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
        <MarkdownView>{'[Online file](https://example.com/report.docx)'}</MarkdownView>
      </ConversationProvider>
    );

    fireEvent.click(screen.getByRole('link', { name: 'Online file' }));

    expect(openBrowserTab).toHaveBeenCalledWith('https://example.com/report.docx');
    expect(openExternalUrlMock).not.toHaveBeenCalled();
    expect(getImageBase64Mock).not.toHaveBeenCalled();
  });

  it('keeps absolute local file links outside the workspace on the existing preview handler', () => {
    const onLocalFileLink = vi.fn();
    render(
      <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
        <MarkdownView onLocalFileLink={onLocalFileLink}>{'[Preview](/other-workspace/report.docx)'}</MarkdownView>
      </ConversationProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    expect(onLocalFileLink).toHaveBeenCalledWith('/other-workspace/report.docx', expect.any(Object));
    expect(getImageBase64Mock).not.toHaveBeenCalled();
  });
});

describe('MarkdownView image previews', () => {
  beforeEach(() => {
    getImageBase64Mock.mockReset().mockResolvedValue(null);
  });

  it('previews the clicked image inside an unrelated preview group and closes it with Escape', async () => {
    render(
      <Image.PreviewGroup srcList={['https://example.com/tool-result.png']}>
        <MarkdownView>{'![poster](https://example.com/poster.png)'}</MarkdownView>
      </Image.PreviewGroup>
    );

    fireEvent.click(screen.getByRole('button', { name: 'poster' }));

    await waitFor(() => {
      expect(document.querySelector('.arco-image-preview-img')).toHaveAttribute(
        'src',
        'https://example.com/poster.png'
      );
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.querySelector('.arco-image-preview-img')).not.toBeInTheDocument();
  });

  it('previews the loaded local image instead of its filesystem path', async () => {
    const imageData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    getImageBase64Mock.mockResolvedValueOnce(imageData);
    render(
      <ConversationProvider value={{ conversation_id: 'conv-1', workspace: '/workspace/demo', type: 'acp' }}>
        <MarkdownView>{'![local poster](./poster.png)'}</MarkdownView>
      </ConversationProvider>
    );

    const thumbnail = await screen.findByRole('img', { name: 'local poster' });
    expect(getImageBase64Mock).toHaveBeenCalledWith({
      path: '/workspace/demo/poster.png',
      workspace: '/workspace/demo',
    });
    fireEvent.click(thumbnail);

    await waitFor(() => expect(document.querySelector('.arco-image-preview-img')).toHaveAttribute('src', imageData));
  });

  it('does not open a preview while the local image is still loading', () => {
    getImageBase64Mock.mockReturnValueOnce(new Promise(() => {}));
    render(<MarkdownView>{'![local poster](./poster.png)'}</MarkdownView>);

    fireEvent.click(screen.getByRole('button', { name: 'local poster' }));

    expect(document.querySelector('.arco-image-preview-img')).not.toBeInTheDocument();
  });

  it('uses a translated preview label when the image has no alt text', () => {
    render(<MarkdownView>{'![](https://example.com/poster.png)'}</MarkdownView>);

    expect(screen.getByRole('button', { name: 'Preview image' })).toBeInTheDocument();
  });
});
