/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import {
  resolveLocalFileLinkPath,
  resolveLocalFileLinkReference,
  resolveWorkspaceFileLinkPath,
  toLocalFileHref,
} from '@/renderer/components/Markdown/markdownUtils';

describe('resolveLocalFileLinkPath', () => {
  it('recognizes Windows absolute paths emitted as root-relative markdown links', () => {
    expect(resolveLocalFileLinkPath('/C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx')).toBe(
      'C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx'
    );
  });

  it('recognizes encoded file URLs', () => {
    expect(resolveLocalFileLinkPath('file:///C:/Users/Administrator/%E7%9C%8B%E6%9D%BF.xlsx')).toBe(
      'C:/Users/Administrator/看板.xlsx'
    );
  });

  it('recognizes common POSIX absolute paths', () => {
    expect(resolveLocalFileLinkPath('/Users/demo/outputs/report.xlsx')).toBe('/Users/demo/outputs/report.xlsx');
  });

  it('recognizes file-like POSIX absolute paths outside common home and temp roots', () => {
    expect(resolveLocalFileLinkPath('/opt/aionui/outputs/report.xlsx')).toBe('/opt/aionui/outputs/report.xlsx');
  });

  it('recognizes line suffixes without confusing Windows drive letters', () => {
    const reference = resolveLocalFileLinkReference('C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421');

    expect(reference).toEqual({
      filePath: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log',
      rawReference: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421',
      line: 1421,
    });
    expect(resolveLocalFileLinkPath('C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421')).toBe(
      'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log'
    );
  });

  it('recognizes line and column suffixes without including the line in the file path', () => {
    const reference = resolveLocalFileLinkReference(
      'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7'
    );

    expect(reference).toEqual({
      filePath: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log',
      rawReference: 'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7',
      line: 1421,
      column: 7,
    });
    expect(resolveLocalFileLinkPath('C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log:1421:7')).toBe(
      'C:/Users/Administrator/AppData/Roaming/AionUi/logs/app.log'
    );
  });

  it('recognizes POSIX hash line references', () => {
    expect(resolveLocalFileLinkReference('/Users/demo/file.ts#L10')).toEqual({
      filePath: '/Users/demo/file.ts',
      rawReference: '/Users/demo/file.ts#L10',
      line: 10,
    });

    expect(resolveLocalFileLinkReference('/Users/demo/file.ts#L10-L20')).toEqual({
      filePath: '/Users/demo/file.ts',
      rawReference: '/Users/demo/file.ts#L10-L20',
      line: 10,
      endLine: 20,
    });
  });

  it('recognizes file URL hash line references and normalizes raw references', () => {
    expect(resolveLocalFileLinkReference('file:///Users/demo/file.ts#L10')).toEqual({
      filePath: '/Users/demo/file.ts',
      rawReference: '/Users/demo/file.ts#L10',
      line: 10,
    });

    expect(resolveLocalFileLinkReference('file:///Users/demo/file.ts#L10-L20')).toEqual({
      filePath: '/Users/demo/file.ts',
      rawReference: '/Users/demo/file.ts#L10-L20',
      line: 10,
      endLine: 20,
    });

    expect(resolveLocalFileLinkReference('file:///Users/demo/My%20File.ts#L10')).toEqual({
      filePath: '/Users/demo/My File.ts',
      rawReference: '/Users/demo/My File.ts#L10',
      line: 10,
    });

    expect(resolveLocalFileLinkReference('file:///Users/demo/%E6%96%87%E4%BB%B6.ts#L10')).toEqual({
      filePath: '/Users/demo/文件.ts',
      rawReference: '/Users/demo/文件.ts#L10',
      line: 10,
    });
  });

  it('recognizes Windows file URL hash lines and ranges', () => {
    expect(resolveLocalFileLinkReference('file:///C:/Users/demo/file.ts#L10')).toEqual({
      filePath: 'C:/Users/demo/file.ts',
      rawReference: 'C:/Users/demo/file.ts#L10',
      line: 10,
    });

    expect(resolveLocalFileLinkReference('file:///C:/Users/demo/file.ts#L10-L20')).toEqual({
      filePath: 'C:/Users/demo/file.ts',
      rawReference: 'C:/Users/demo/file.ts#L10-L20',
      line: 10,
      endLine: 20,
    });
  });

  it('prioritizes hash line references over colon suffixes', () => {
    expect(resolveLocalFileLinkReference('/Users/demo/file.ts:10#L20')).toEqual({
      filePath: '/Users/demo/file.ts',
      rawReference: '/Users/demo/file.ts#L20',
      line: 20,
    });
  });

  it('rejects unsupported hash line formats and remote hash links', () => {
    expect(resolveLocalFileLinkReference('user.ts')).toBeNull();
    expect(resolveLocalFileLinkReference('./user.ts')).toBeNull();
    expect(resolveLocalFileLinkReference('../user.ts')).toBeNull();
    expect(resolveLocalFileLinkReference('/settings')).toBeNull();
    expect(resolveLocalFileLinkReference('https://aionui.com/docs#L10')).toBeNull();
    expect(resolveLocalFileLinkReference('https://github.com/org/repo/blob/main/file.ts#L10')).toBeNull();
    expect(resolveLocalFileLinkReference('/Users/demo/file.ts#l10')).toBeNull();
    expect(resolveLocalFileLinkReference('/Users/demo/file.ts#L10-l20')).toBeNull();
  });

  it('does not treat normal web links or app routes as local files', () => {
    expect(resolveLocalFileLinkPath('https://aionui.com/docs')).toBeNull();
    expect(resolveLocalFileLinkPath('/settings')).toBeNull();
  });

  it('formats local file paths as file URLs for browser link copying', () => {
    expect(toLocalFileHref('C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx')).toBe(
      'file:///C:/Users/Administrator/AppData/Roaming/AionUi/report.xlsx'
    );
    expect(toLocalFileHref('/var/folders/demo/report.xlsx')).toBe('file:///var/folders/demo/report.xlsx');
  });
});

describe('resolveWorkspaceFileLinkPath', () => {
  it.each([
    ['report.docx', 'C:\\Users\\demo\\workspace', 'C:/Users/demo/workspace/report.docx'],
    ['poster.png', '/home/demo/workspace', '/home/demo/workspace/poster.png'],
    ['./outputs/中文%20海报.png', 'C:/workspace/', 'C:/workspace/outputs/中文 海报.png'],
    ['outputs\\report.docx', 'C:/workspace', 'C:/workspace/outputs/report.docx'],
    ['out/../report.docx', '/home/demo/workspace', '/home/demo/workspace/report.docx'],
    ['README', '/home/demo/workspace', '/home/demo/workspace/README'],
    ['poster.png', '\\\\server\\share\\workspace', '//server/share/workspace/poster.png'],
  ])('resolves %s inside workspace %s', (href, workspace, expected) => {
    expect(resolveWorkspaceFileLinkPath(href, workspace)).toBe(expected);
  });

  it.each([
    ['sandbox:/mnt/data/report.docx', 'C:/workspace', 'C:/workspace/report.docx'],
    ['sandbox://mnt/data/report.docx', 'C:/workspace', 'C:/workspace/report.docx'],
    ['/mnt/data/report.docx', '/home/demo/workspace', '/home/demo/workspace/report.docx'],
    ['C:/workspace/report.docx', 'C:/workspace', 'C:/workspace/report.docx'],
    ['file:///home/demo/workspace/report.docx', '/home/demo/workspace', '/home/demo/workspace/report.docx'],
    ['C:/workspace/README', 'C:/workspace', 'C:/workspace/README'],
    ['file:///C:/workspace/README', 'C:/workspace', 'C:/workspace/README'],
  ])('resolves %s to a file inside workspace %s', (href, workspace, expected) => {
    expect(resolveWorkspaceFileLinkPath(href, workspace)).toBe(expected);
  });

  it.each([
    ['C:/workspace-other/report.docx', 'C:/workspace'],
    ['/home/demo/other/report.docx', '/home/demo/workspace'],
    ['sandbox:/mnt/data/../report.docx', '/home/demo/workspace'],
    ['sandbox://tmp/report.docx', '/home/demo/workspace'],
  ])('rejects %s when it is outside workspace %s', (href, workspace) => {
    expect(resolveWorkspaceFileLinkPath(href, workspace)).toBeNull();
  });

  it.each([
    '../report.docx',
    'out/../../report.docx',
    '%2e%2e%2freport.docx',
    'out/%2E%2E/%2e%2e/report.docx',
    '..%5creport.docx',
    'output/report:stream.docx',
    'output/report%3Astream.docx',
    'output/report%00.docx',
    'output/report\n.docx',
  ])('rejects unsafe workspace file reference %j', (href) => {
    expect(resolveWorkspaceFileLinkPath(href, 'C:/workspace')).toBeNull();
  });

  it.each([
    'http://example.com/poster.png',
    'https://example.com/report.docx',
    '//cdn.example.com/poster.png',
    '\\\\server\\share\\report.docx',
    '/tmp/report.docx',
    'C:/workspace/report.docx',
    'C:report.docx',
    'file:///C:/workspace/report.docx',
    'mailto:help@example.com',
    '#section',
    '?download=1',
    'report.docx?download=1',
    'report.docx#section',
  ])('leaves non-workspace-relative link %s to its existing handler', (href) => {
    expect(resolveWorkspaceFileLinkPath(href, '/home/demo/workspace')).toBeNull();
  });

  it.each([undefined, ''])('does not resolve relative files without a workspace (%s)', (workspace) => {
    expect(resolveWorkspaceFileLinkPath('report.docx', workspace)).toBeNull();
  });
});
