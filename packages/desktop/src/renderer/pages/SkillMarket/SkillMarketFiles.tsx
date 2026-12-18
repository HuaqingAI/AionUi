/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { SkillMarketFile } from '@/common/types/agent/skillMarket';
import MarkdownView from '@/renderer/components/Markdown';
import CodeEditor from '@/renderer/pages/conversation/Preview/components/editors/CodeEditor';
import { Empty, Spin, Tree } from '@arco-design/web-react';
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';
import { MarketError } from './MarketFeedback';
import { unwrapMarketResult } from './marketUi';

type SkillMarketFilesProps = { namespace: string; slug: string; version: string };
type FileTreeNode = { key: string; title: string; isLeaf: boolean; children?: FileTreeNode[] };

/** Browse fixed-version remote files without exposing local filesystem actions. */
export default function SkillMarketFiles({ namespace, slug, version }: SkillMarketFilesProps): React.ReactElement {
  const { t } = useTranslation();
  const scope = JSON.stringify([namespace, slug, version]);
  const [selection, setSelection] = useState<{ scope: string; path: string } | null>(null);
  const {
    data: files,
    error: filesError,
    isLoading: loadingFiles,
    mutate: reloadFiles,
  } = useSWR<SkillMarketFile[]>(
    ['skill-market.files', namespace, slug, version],
    () => ipcBridge.skillMarket.files.invoke({ namespace, slug, version }).then(unwrapMarketResult),
    { shouldRetryOnError: false, revalidateOnFocus: false, keepPreviousData: false }
  );
  const treeData = useMemo(() => {
    const roots: FileTreeNode[] = [];
    const directories = new Map<string, FileTreeNode>();
    const paths = new Set((files ?? []).map((file) => file.path));
    for (const filePath of paths) {
      const segments = filePath.split('/');
      let children = roots;
      let currentPath = '';
      for (const [index, segment] of segments.entries()) {
        currentPath = currentPath ? `${currentPath}/${segment}` : segment;
        if (index === segments.length - 1) {
          children.push({ key: filePath, title: segment, isLeaf: true });
          continue;
        }
        let directory = directories.get(currentPath);
        if (!directory) {
          directory = { key: `${currentPath}/`, title: segment, isLeaf: false, children: [] };
          directories.set(currentPath, directory);
          children.push(directory);
        }
        children = directory.children ?? [];
      }
    }
    const pending = [roots];
    while (pending.length) {
      const nodes = pending.pop();
      if (!nodes) continue;
      nodes.sort((left, right) => Number(left.isLeaf) - Number(right.isLeaf) || left.title.localeCompare(right.title));
      for (const node of nodes) {
        if (node.children) pending.push(node.children);
      }
    }
    return roots;
  }, [files]);
  const preferredPath = useMemo(
    () =>
      files?.find((file) => file.path.toLowerCase() === 'skill.md')?.path ??
      files?.toSorted((left, right) => left.path.localeCompare(right.path))[0]?.path ??
      '',
    [files]
  );
  const selectedPath =
    selection?.scope === scope && files?.some((file) => file.path === selection.path) ? selection.path : preferredPath;
  const {
    data: selectedFile,
    error: fileError,
    isLoading: loadingFile,
    mutate: reloadFile,
  } = useSWR(
    selectedPath ? ['skill-market.file', namespace, slug, version, selectedPath] : null,
    async () => {
      const file = unwrapMarketResult(
        await ipcBridge.skillMarket.file.invoke({ namespace, slug, version, path: selectedPath })
      );
      if (file.path !== selectedPath) throw new Error('Unexpected skill file path');
      return file;
    },
    { shouldRetryOnError: false, revalidateOnFocus: false, keepPreviousData: false }
  );

  if (loadingFiles) {
    return (
      <div className='h-320px flex items-center justify-center' role='status' aria-label={t('common.loading')}>
        <Spin />
      </div>
    );
  }
  if (filesError) return <MarketError error={filesError} onRetry={() => void reloadFiles()} />;
  if (!files?.length) {
    return (
      <div className='py-48px'>
        <Empty description={t('settings.skillMarket.filesEmpty')} />
      </div>
    );
  }

  return (
    <div
      data-testid='skill-market-files'
      className='h-520px min-h-0 flex flex-col overflow-hidden rounded-10px border border-solid border-border-2 md:flex-row'
    >
      <div
        className='h-160px shrink-0 overflow-auto bg-fill-1 p-8px md:h-auto md:w-200px'
        role='region'
        aria-label={t('settings.skillMarket.files')}
      >
        <Tree
          key={scope}
          data-testid='skill-market-file-tree'
          treeData={treeData}
          defaultExpandedKeys={treeData.filter((node) => !node.isLeaf).map((node) => node.key)}
          selectedKeys={selectedPath ? [selectedPath] : []}
          actionOnClick={['select', 'expand']}
          onSelect={(keys) => {
            const filePath = keys[0];
            if (typeof filePath === 'string' && files.some((file) => file.path === filePath)) {
              setSelection({ scope, path: filePath });
            }
          }}
        />
      </div>
      <div className='min-h-0 min-w-0 flex flex-1 flex-col'>
        <div className='h-40px shrink-0 flex items-center border-b border-solid border-border-2 px-12px'>
          <span className='min-w-0 truncate text-12px text-t-secondary' title={selectedPath}>
            {selectedPath}
          </span>
        </div>
        <div data-testid='skill-market-file-content' className='min-h-0 flex-1 overflow-hidden'>
          {loadingFile ? (
            <div className='size-full flex items-center justify-center' role='status' aria-label={t('common.loading')}>
              <Spin />
            </div>
          ) : fileError ? (
            <div className='size-full overflow-auto px-14px'>
              <MarketError error={fileError} onRetry={() => void reloadFile()} />
            </div>
          ) : selectedFile?.content === null ? (
            <div className='size-full flex items-center justify-center p-16px'>
              <Empty description={t('settings.skillMarket.binaryFile')} />
            </div>
          ) : selectedFile ? (
            /\.(?:md|markdown|mdown)$/i.test(selectedPath) ? (
              <div className='size-full overflow-auto p-14px'>
                <MarkdownView key={`${scope}:${selectedPath}`} remoteOnly>
                  {selectedFile.content}
                </MarkdownView>
              </div>
            ) : (
              <CodeEditor
                key={`${scope}:${selectedPath}`}
                value={selectedFile.content}
                fileName={selectedPath}
                readOnly
                onChange={() => undefined}
              />
            )
          ) : (
            <div className='size-full flex items-center justify-center p-16px'>
              <Empty description={t('settings.skillMarket.selectFile')} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
