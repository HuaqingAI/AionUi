/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export type OrderCoverage = 'verified' | 'partial' | 'unavailable';

export type OrderAlias = { namespace: string; value: string };

export type TextSegmentManifest = {
  segmentOrdinal: number;
  contentRevision: number;
  lengthUtf16: number;
  digest: string;
  digestVersion: 1;
  boundaryReason: 'tool' | 'thinking' | 'message' | 'turnEnd';
  parentMessageId?: string;
  startUtf16?: number;
  endUtf16?: number;
  finalized: boolean;
};

export type OrderEntry = {
  scopeKey: string;
  conversationId: string;
  blockKey: string;
  turnKey: string;
  sequence: number;
  generation: number;
  kind: 'user' | 'text' | 'thinking' | 'tool' | 'interaction' | 'turnBoundary' | 'gap';
  messageType?: string;
  aliases: OrderAlias[];
  observedAt: number;
  observationSessionId: string;
  finalized: boolean;
  textManifest?: TextSegmentManifest;
  boundary?: {
    phase: 'start' | 'completed' | 'cancelled' | 'error';
    finalTextBlockKeys?: string[];
    coverage: 'verified' | 'partial';
  };
};

export type OrderEntryDraft = Omit<OrderEntry, 'scopeKey' | 'conversationId' | 'sequence' | 'generation'>;

export type OrderConversationHead = {
  scopeKey: string;
  conversationId: string;
  nextSequence: number;
  generation: number;
  revision: number;
  accessedAt: number;
  estimatedBytes: number;
  active: boolean;
  coverage: OrderCoverage;
};

export type OrderWriterLease = {
  scopeKey: string;
  ownerId: string;
  fence: number;
  expiresAt: number;
};

export type OrderWindow = {
  head?: OrderConversationHead;
  entries: OrderEntry[];
  deleted: boolean;
  hasMore: boolean;
};

export type OrderReadWindow = {
  turnKeys?: readonly string[];
  aliases?: readonly OrderAlias[];
  afterSequence?: number;
  beforeSequence?: number;
  limit?: number;
};

export type OrderDatabaseChange = {
  scopeKey: string;
  conversationId: string;
  revision: number;
  type: 'updated' | 'deleted' | 'evicted';
};

export type OrderWriteOptions = {
  lease: OrderWriterLease;
  generation?: number;
  active?: boolean;
  coverage?: OrderCoverage;
};

export type OrderWriteResult =
  | { status: 'committed'; entries: OrderEntry[]; head: OrderConversationHead }
  | { status: 'deleted' | 'stale-lease' | 'stale-generation' | 'capacity' | 'unavailable' };
