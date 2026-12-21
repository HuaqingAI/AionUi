/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';

import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';

// Import KaTeX CSS to make it available in the document
import 'katex/dist/katex.min.css';

import { isElectronDesktop, openExternalUrl } from '@/renderer/utils/platform';
import { parseHttpUrl } from '@/renderer/utils/url';
import { useOptionalPreviewContext } from '@/renderer/pages/conversation/Preview/context/PreviewContext';
import { useConversationContextSafe } from '@/renderer/hooks/context/ConversationContext';
import { downloadFileFromPath } from '@/renderer/utils/file/download';
import classNames from 'classnames';
import { Button, Image, Link, Message } from '@arco-design/web-react';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { convertLatexDelimiters } from '@renderer/utils/chat/latexDelimiters';
import LocalImageView from '@renderer/components/media/LocalImageView';
import CodeBlock from './CodeBlock';
import LocalFileLink from './LocalFileLink';
import ShadowView from './ShadowView';
import { MARKDOWN_REMARK_PLUGINS, MarkdownTable, MarkdownTd } from './markdownComponents';
import { resolveLocalFileLinkPath, resolveLocalFileLinkReference, resolveWorkspaceFileLinkPath } from './markdownUtils';
import type { LocalFileLinkReference } from './markdownUtils';

const isLocalFilePath = (src: string): boolean => {
  if (src.startsWith('http://') || src.startsWith('https://')) return false;
  if (src.startsWith('data:')) return false;
  return true;
};

type MarkdownViewProps = {
  children: string;
  hiddenCodeCopyButton?: boolean;
  codeStyle?: React.CSSProperties;
  className?: string;
  onRef?: (el?: HTMLDivElement | null) => void;
  onLocalFileLink?: (path: string, reference?: LocalFileLinkReference) => void | Promise<void>;
  /** Enable raw HTML rendering in markdown content. Use with caution — only for trusted sources. */
  allowHtml?: boolean;
  /** Untrusted remote documents cannot access workspace files or render raw HTML. */
  remoteOnly?: boolean;
};

const MarkdownView: React.FC<MarkdownViewProps> = React.memo(
  ({
    hiddenCodeCopyButton,
    codeStyle,
    className,
    onRef,
    onLocalFileLink,
    allowHtml,
    remoteOnly = false,
    children: childrenProp,
  }) => {
    const { t } = useTranslation();
    const preview = useOptionalPreviewContext();
    const conversation = useConversationContextSafe();
    const workspace = remoteOnly ? undefined : conversation?.workspace;
    const [imagePreview, setImagePreview] = useState<{ src: string; alt: string } | null>(null);

    const handleImagePreview = useCallback((e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!(e.currentTarget instanceof HTMLElement)) return;
      const image = e.currentTarget.querySelector('img');
      if (!image?.getAttribute('src')) return;
      setImagePreview({ src: image.currentSrc || image.src, alt: image.alt });
    }, []);

    const normalizedChildren = useMemo(() => {
      if (typeof childrenProp === 'string') {
        let text = remoteOnly ? childrenProp : childrenProp.replace(/file:\/\//g, '');
        text = convertLatexDelimiters(text);
        return text;
      }
      return childrenProp;
    }, [childrenProp, remoteOnly]);

    const handleLinkClick = useCallback(
      (e: React.MouseEvent<HTMLAnchorElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const href = (e.currentTarget as HTMLAnchorElement).href;
        if (!href) return;
        // Electron can use the built-in browser; WebUI opens a new browser tab.
        const httpUrl = parseHttpUrl(href);
        if (remoteOnly && !httpUrl) return;
        if (!remoteOnly && httpUrl && preview && isElectronDesktop()) {
          preview.openBrowserTab(httpUrl);
          return;
        }
        openExternalUrl(href).catch((error: unknown) => {
          console.error(t('messages.openLinkFailed'), error);
        });
      },
      [t, preview, remoteOnly]
    );

    const handleWorkspaceFileDownload = useCallback(
      async (filePath: string) => {
        try {
          await downloadFileFromPath(filePath, filePath.split(/[\\/]/).pop() || filePath, workspace);
        } catch {
          Message.error(t('messages.downloadFailed'));
        }
      },
      [t, workspace]
    );

    // Memoize components so React preserves component identity across re-renders.
    // Without this, every streaming update creates new function references → React
    // unmounts/remounts all custom components → hooks & DOM state are lost.
    const components = useMemo(
      () => ({
        span: ({ node: _node, className: cn, children: ch, ...rest }: Record<string, unknown>) => (
          <span {...(rest as React.HTMLAttributes<HTMLSpanElement>)} className={cn as string}>
            {ch as React.ReactNode}
          </span>
        ),
        code: (props: Record<string, unknown>) => (
          <CodeBlock
            {...(props as Parameters<typeof CodeBlock>[0])}
            className={remoteOnly ? 'language-text' : (props.className as string | undefined)}
            codeStyle={codeStyle}
            hiddenCodeCopyButton={hiddenCodeCopyButton}
            diagramPanZoom
          />
        ),
        a: ({ node: _node, ...rest }: Record<string, unknown>) => {
          const anchorProps = rest as React.AnchorHTMLAttributes<HTMLAnchorElement>;
          const rawHref = typeof anchorProps.href === 'string' ? anchorProps.href : '';
          if (remoteOnly) {
            const httpUrl = /^https?:\/\//i.test(rawHref) ? parseHttpUrl(rawHref) : null;
            if (!httpUrl) return <span>{anchorProps.children}</span>;
            return (
              <Link href={httpUrl} target='_blank' rel='noopener noreferrer' onClick={handleLinkClick}>
                {anchorProps.children}
              </Link>
            );
          }
          const workspaceFilePath = resolveWorkspaceFileLinkPath(rawHref, workspace);
          if (workspaceFilePath) {
            return (
              <LocalFileLink
                reference={{ filePath: workspaceFilePath, rawReference: workspaceFilePath }}
                onOpen={handleWorkspaceFileDownload}
              >
                {anchorProps.children}
              </LocalFileLink>
            );
          }
          const localFileReference = resolveLocalFileLinkReference(rawHref);
          if (localFileReference) {
            return (
              <LocalFileLink reference={localFileReference} onOpen={onLocalFileLink}>
                {anchorProps.children}
              </LocalFileLink>
            );
          }
          return (
            <a {...anchorProps} href={anchorProps.href} target='_blank' rel='noreferrer' onClick={handleLinkClick} />
          );
        },
        table: MarkdownTable,
        td: MarkdownTd,
        img: ({ node: _node, ...rest }: Record<string, unknown>) => {
          const imgProps = rest as React.ImgHTMLAttributes<HTMLImageElement>;
          if (remoteOnly && !/^https:\/\//i.test(imgProps.src || '')) return <span>{imgProps.alt || ''}</span>;
          return (
            <Button
              className='markdown-image-preview'
              aria-label={imgProps.alt || t('preview.preview')}
              onClick={handleImagePreview}
            >
              {!remoteOnly && isLocalFilePath(imgProps.src || '') ? (
                <LocalImageView
                  src={decodeURIComponent(imgProps.src || '')}
                  alt={imgProps.alt || ''}
                  className={imgProps.className}
                />
              ) : (
                <img {...imgProps} alt={imgProps.alt || ''} />
              )}
            </Button>
          );
        },
      }),
      [
        codeStyle,
        hiddenCodeCopyButton,
        handleLinkClick,
        handleImagePreview,
        handleWorkspaceFileDownload,
        onLocalFileLink,
        t,
        workspace,
        remoteOnly,
      ]
    );

    const rehypePlugins = useMemo(
      () => (allowHtml && !remoteOnly ? [rehypeRaw, rehypeKatex] : [rehypeKatex]),
      [allowHtml, remoteOnly]
    );

    return (
      <div className={classNames('relative w-full', className)}>
        <ShadowView>
          <div ref={onRef} className='markdown-shadow-body'>
            <ReactMarkdown
              remarkPlugins={MARKDOWN_REMARK_PLUGINS}
              rehypePlugins={rehypePlugins}
              components={components}
              skipHtml={remoteOnly}
              urlTransform={(url) => {
                if (remoteOnly) return /^https?:\/\//i.test(url) && parseHttpUrl(url) ? defaultUrlTransform(url) : '';
                return resolveWorkspaceFileLinkPath(url, workspace) || resolveLocalFileLinkPath(url)
                  ? url
                  : defaultUrlTransform(url);
              }}
            >
              {normalizedChildren}
            </ReactMarkdown>
          </div>
        </ShadowView>
        {imagePreview && (
          <Image.PreviewGroup
            srcList={[imagePreview.src]}
            current={0}
            className='[&_.arco-image-preview-arrow]:hidden'
            imgAttributes={{ alt: imagePreview.alt }}
            visible
            actionsLayout={['zoomIn', 'zoomOut', 'originalSize', 'rotateLeft', 'rotateRight']}
            onVisibleChange={(visible) => {
              if (!visible) setImagePreview(null);
            }}
          />
        )}
      </div>
    );
  }
);

MarkdownView.displayName = 'MarkdownView';

export default MarkdownView;
