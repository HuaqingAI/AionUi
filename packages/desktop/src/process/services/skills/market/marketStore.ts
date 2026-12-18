/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SkillDisplayMetadata, SkillMarketOperation, SkillMarketRef } from '@/common/types/agent/skillMarket';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PackageFile } from './packageSecurity';

export type MarketReceipt = SkillMarketRef &
  SkillDisplayMetadata & {
    coordinate: string;
    version: string;
    localSkillName: string;
    packageSha256: string;
    files: PackageFile[];
    operationId: string;
    installedAt: number;
    invalidated?: boolean;
    metadataAttemptedAt?: number;
    displayMetadataVersion?: number;
  };
export type StoredOperation = SkillMarketOperation &
  SkillMarketRef &
  SkillDisplayMetadata & {
    requestId: string;
    files?: PackageFile[];
    packageSha256?: string;
    metadataAttemptedAt?: number;
    displayMetadataVersion?: number;
  };
export type MarketAccountData = {
  schemaVersion: 1;
  receipts: Record<string, MarketReceipt>;
  operations: Record<string, StoredOperation>;
};

/** Source ownership is application data; no metadata is written into skill packages or Core tables. */
export class MarketStore {
  private readonly accounts = new Map<string, MarketAccountData>();
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly dataDir: string) {}

  accountKey(scope: string): string {
    return createHash('sha256').update(scope).digest('hex');
  }

  async read(scope: string): Promise<MarketAccountData> {
    const pending = this.pending.get(scope);
    if (pending) await pending.catch((): void => undefined);
    return structuredClone(await this.load(scope));
  }

  async update(scope: string, mutate: (data: MarketAccountData) => void): Promise<void> {
    const previous = this.pending.get(scope) ?? Promise.resolve();
    const write = previous
      .catch((): void => undefined)
      .then(async () => {
        const draft = structuredClone(await this.load(scope));
        mutate(draft);
        const completed = Object.values(draft.operations)
          .filter((operation) => ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(operation.phase))
          .toSorted((left, right) => right.updatedAt - left.updatedAt);
        for (const operation of completed.slice(128)) delete draft.operations[operation.operationId];
        const directory = path.join(this.dataDir, 'accounts', this.accountKey(scope));
        await fs.mkdir(directory, { recursive: true });
        const target = path.join(directory, 'installations.json');
        const temporary = path.join(directory, `${randomUUID()}.tmp`);
        try {
          await fs.writeFile(temporary, `${JSON.stringify(draft)}\n`, { flag: 'wx', mode: 0o600 });
          await fs.rename(temporary, target);
          this.accounts.set(scope, draft);
        } finally {
          await fs.rm(temporary, { force: true }).catch((): void => undefined);
        }
      });
    this.pending.set(scope, write);
    try {
      await write;
    } finally {
      if (this.pending.get(scope) === write) this.pending.delete(scope);
    }
  }

  private async load(scope: string): Promise<MarketAccountData> {
    const existing = this.accounts.get(scope);
    if (existing) return existing;
    let data: MarketAccountData;
    try {
      const raw = JSON.parse(
        await fs.readFile(path.join(this.dataDir, 'accounts', this.accountKey(scope), 'installations.json'), 'utf8')
      ) as MarketAccountData;
      if (
        raw.schemaVersion !== 1 ||
        !raw.operations ||
        !raw.receipts ||
        Array.isArray(raw.operations) ||
        Array.isArray(raw.receipts)
      )
        throw new Error('Invalid marketplace source record');
      data = raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      data = { schemaVersion: 1, receipts: {}, operations: {} };
    }
    this.accounts.set(scope, data);
    return data;
  }
}
