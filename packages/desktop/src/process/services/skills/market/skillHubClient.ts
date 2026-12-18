/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  SkillMarketCategory,
  SkillMarketDetail,
  SkillMarketDetailRequest,
  SkillMarketErrorCode,
  SkillMarketEvaluation,
  SkillMarketEvaluationDimension,
  SkillMarketFileContent,
  SkillMarketFileRequest,
  SkillMarketFilesRequest,
  SkillMarketItem,
  SkillMarketPage,
  SkillMarketQuery,
  SkillMarketRef,
  SkillMarketVersion,
} from '@/common/types/agent/skillMarket';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import yaml from 'js-yaml';
import { marketError, SkillMarketError } from './errors';
import { packagePath, type PackageFile } from './packageSecurity';

const API_ORIGIN = 'https://api.skillhub.cn';
const DOWNLOAD_HOSTS = new Set([
  'api.skillhub.cn',
  'skillhub-1388575217.cos.ap-guangzhou.myqcloud.com',
  'skillhub-1388575217.cos.accelerate.myqcloud.com',
]);
const ICON_HOSTS = new Set([...DOWNLOAD_HOSTS, 'cloudcache.tencent-cloud.com']);
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_FILE_PREVIEW_BYTES = 1024 * 1024;
type TrendingSnapshot = {
  entries: Array<{ item: SkillMarketItem; searchText: string }>;
  updatedAt: number;
};

export const objectValue = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const textValue = (value: unknown): string => (typeof value === 'string' ? value : '');
const numberValue = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const dateValue = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000
    ? value
    : null;
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 30) : [];

export function validateRef(ref: SkillMarketRef): void {
  if (
    !ref ||
    typeof ref !== 'object' ||
    typeof ref.namespace !== 'string' ||
    typeof ref.slug !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(ref.namespace) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(ref.slug)
  ) {
    throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
  }
}

export function validateFilesRequest(request: SkillMarketFilesRequest): void {
  validateRef(request);
  if (
    typeof request.version !== 'string' ||
    !request.version ||
    request.version.length > 100 ||
    [...request.version].some((character) => character.charCodeAt(0) < 32)
  )
    throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
}

export function validateQuery(query: SkillMarketQuery): void {
  if (
    !query ||
    typeof query !== 'object' ||
    !Number.isInteger(query.page) ||
    query.page < 1 ||
    query.page > 100_000 ||
    ![24, 48].includes(query.pageSize) ||
    (query.keyword !== undefined && typeof query.keyword !== 'string') ||
    (query.category !== undefined && typeof query.category !== 'string') ||
    [...(query.keyword ?? '')].length > 200 ||
    (query.category && !/^[a-z0-9-]{1,100}$/.test(query.category)) ||
    (query.sort !== undefined && !['downloads', 'stars', 'updated_at', 'trending'].includes(query.sort))
  ) {
    throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
  }
}

export function skillCoordinate(ref: SkillMarketRef): string {
  validateRef(ref);
  return `@${ref.namespace}/${ref.slug}`;
}

function httpsUrl(value: unknown): string | null {
  try {
    const url = new URL(textValue(value));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function normalizeItem(rawValue: unknown): SkillMarketItem | null {
  const raw = objectValue(rawValue);
  const ns = objectValue(raw.namespace);
  const namespace = textValue(ns.handle);
  const slug = textValue(ns.publicSlug) || textValue(raw.slug);
  try {
    validateRef({ namespace, slug });
  } catch {
    return null;
  }
  const stats = objectValue(raw.stats);
  return {
    namespace,
    slug,
    coordinate: skillCoordinate({ namespace, slug }),
    name: textValue(raw.displayName) || textValue(raw.name) || slug,
    author: textValue(ns.displayName) || textValue(raw.ownerName) || namespace,
    requiresApiKey:
      objectValue(raw.labels).requires_api_key === 'true' || objectValue(raw.tags).requires_api_key === 'true',
    description: textValue(raw.description) || textValue(raw.summary),
    descriptionZh: textValue(raw.description_zh) || textValue(raw.summary_zh) || undefined,
    iconUrl: httpsUrl(raw.iconUrl ?? raw.icon_url),
    category: textValue(raw.category),
    version: textValue(raw.version) || textValue(objectValue(raw.tags).latest),
    downloads: numberValue(raw.downloads ?? stats.downloads),
    stars: numberValue(raw.stars ?? stats.stars),
    updatedAt: dateValue(raw.updated_at ?? raw.updatedAt),
    installation: { state: 'not_installed' },
  };
}

export function declaredDependencies(readme: string): SkillMarketDetail['dependencies'] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readme);
  if (!match) return { bins: [], env: [], platforms: [] };
  try {
    const frontmatter = objectValue(yaml.load(match[1], { schema: yaml.JSON_SCHEMA }));
    let metadata = frontmatter.metadata;
    if (typeof metadata === 'string') metadata = JSON.parse(metadata) as unknown;
    const parsed = objectValue(metadata);
    const agentMetadata = objectValue(parsed.clawdbot ?? parsed.openclaw ?? parsed.clawdis);
    const required = objectValue(agentMetadata.requires);
    return {
      bins: stringList(required.bins),
      env: stringList(required.env),
      platforms: stringList(agentMetadata.os ?? frontmatter.os),
    };
  } catch {
    return { bins: [], env: [], platforms: [] };
  }
}

export class SkillHubClient {
  private trendingCache?: TrendingSnapshot;
  private trendingRequest?: Promise<TrendingSnapshot>;

  constructor(private readonly fetchPublic: typeof fetch = fetch) {}

  private async response(
    url: URL,
    signal: AbortSignal,
    unavailable: SkillMarketErrorCode,
    download = false,
    allowCos = download,
    options?: { hosts: ReadonlySet<string>; accept: string }
  ): Promise<Response> {
    try {
      let target = url;
      for (let redirects = 0; redirects < 5; redirects += 1) {
        if (
          target.protocol !== 'https:' ||
          target.username ||
          target.password ||
          (target.port && target.port !== '443') ||
          !(options?.hosts
            ? options.hosts.has(target.hostname)
            : allowCos
              ? DOWNLOAD_HOSTS.has(target.hostname)
              : target.origin === API_ORIGIN)
        ) {
          throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
        }
        const response = await this.fetchPublic(target.href, {
          signal,
          redirect: 'manual',
          credentials: 'omit',
          headers: {
            Accept: options?.accept ?? (download ? 'application/zip' : 'application/json, text/markdown'),
            'User-Agent': 'AionUi-SkillMarket/1.0',
          },
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          if (!location) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
          target = new URL(location, target);
          continue;
        }
        if (response.status === 429) {
          const retry = Number(response.headers.get('retry-after'));
          await response.body?.cancel();
          throw new SkillMarketError(
            'SKILL_MARKET_RATE_LIMITED',
            { retryAfter: Number.isFinite(retry) && retry > 0 ? Math.min(retry, 86400) : 60 },
            true
          );
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new SkillMarketError(
            response.status === 404 ? unavailable : 'SKILL_MARKET_NETWORK_ERROR',
            undefined,
            response.status >= 500
          );
        }
        return response;
      }
      throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    } catch (error) {
      throw marketError(error);
    }
  }

  private async text(
    url: URL,
    unavailable: SkillMarketErrorCode = 'SKILL_MARKET_NOT_FOUND',
    allowCos = false,
    signal = AbortSignal.timeout(15_000)
  ): Promise<string> {
    const response = await this.response(url, signal, unavailable, false, allowCos);
    const reader = response.body?.getReader();
    if (!reader) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
        chunks.push(value);
      }
      return Buffer.concat(chunks).toString('utf8');
    } catch (error) {
      await reader.cancel().catch((): void => undefined);
      throw marketError(error);
    } finally {
      reader.releaseLock();
    }
  }

  private async json(
    url: URL,
    unavailable?: SkillMarketErrorCode,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    try {
      return objectValue(JSON.parse(await this.text(url, unavailable, false, signal)) as unknown);
    } catch (error) {
      throw marketError(error);
    }
  }

  async categories(): Promise<SkillMarketCategory[]> {
    const payload = await this.json(new URL('/api/v1/categories', API_ORIGIN));
    if (!Array.isArray(payload.items)) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    return payload.items
      .map(objectValue)
      .filter((item) => item.active === true && typeof item.key === 'string')
      .toSorted((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0))
      .map((item) => ({
        key: textValue(item.key),
        name: textValue(item.name),
        nameEn: textValue(item.nameEn) || textValue(item.name),
      }));
  }

  async list(query: SkillMarketQuery): Promise<SkillMarketPage> {
    validateQuery(query);
    const sort = query.sort ?? 'stars';
    if (sort === 'trending') {
      const snapshot = await this.trendingSnapshot();
      const keyword = query.keyword?.trim().toLocaleLowerCase() ?? '';
      const filtered = snapshot.entries.filter(
        ({ item, searchText }) =>
          (!query.category || item.category === query.category) && (!keyword || searchText.includes(keyword))
      );
      const start = (query.page - 1) * query.pageSize;
      return {
        items: structuredClone(filtered.slice(start, start + query.pageSize).map(({ item }) => item)),
        total: filtered.length,
        page: query.page,
        pageSize: query.pageSize,
        fetchedAt: snapshot.updatedAt,
        isStale: snapshot.isStale,
      };
    }
    const url = new URL('/api/skills', API_ORIGIN);
    url.search = new URLSearchParams({
      page: String(query.page),
      pageSize: String(query.pageSize),
      keyword: query.keyword?.trim() ?? '',
      category: query.category ?? '',
      sortBy: sort,
      order: 'desc',
    }).toString();
    const payload = await this.json(url);
    const data = objectValue(payload.data);
    if (payload.code !== 0 || !Array.isArray(data.skills) || numberValue(data.total) === null)
      throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    return {
      items: data.skills.map(normalizeItem).filter((item): item is SkillMarketItem => item !== null),
      total: Number(data.total),
      page: query.page,
      pageSize: query.pageSize,
      fetchedAt: Date.now(),
      isStale: false,
    };
  }

  private async trendingSnapshot(): Promise<TrendingSnapshot & { isStale: boolean }> {
    if (this.trendingCache && Date.now() - this.trendingCache.updatedAt < 60_000)
      return { ...this.trendingCache, isStale: false };
    let pending = this.trendingRequest;
    if (!pending) {
      pending = this.fetchTrendingSnapshot();
      this.trendingRequest = pending;
    }
    try {
      const snapshot = await pending;
      this.trendingCache = snapshot;
      return { ...snapshot, isStale: false };
    } catch (error) {
      if (this.trendingCache && Date.now() - this.trendingCache.updatedAt <= 86_400_000)
        return { ...this.trendingCache, isStale: true };
      throw error;
    } finally {
      if (this.trendingRequest === pending) this.trendingRequest = undefined;
    }
  }

  private async fetchTrendingSnapshot(): Promise<TrendingSnapshot> {
    const payload = await this.json(new URL('/api/v1/showcase/trending', API_ORIGIN));
    if (payload.section !== 'trending' || !Array.isArray(payload.skills))
      throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
    if (payload.skills.length > 1000) throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
    const entries: TrendingSnapshot['entries'] = [];
    const seen = new Set<string>();
    for (const value of payload.skills) {
      const item = normalizeItem(value);
      if (!item || seen.has(item.coordinate)) continue;
      seen.add(item.coordinate);
      const raw = objectValue(value);
      const searchText = [
        item.name,
        textValue(raw.name),
        item.description,
        item.descriptionZh,
        item.slug,
        item.author,
        item.namespace,
        item.coordinate,
        textValue(raw.ownerName),
        textValue(objectValue(raw.publisher).name),
        ...(Array.isArray(raw.tags) ? raw.tags.filter((tag): tag is string => typeof tag === 'string') : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase();
      entries.push({ item, searchText });
    }
    return { entries, updatedAt: Date.now() };
  }

  private async skill(
    ref: SkillMarketRef,
    signal?: AbortSignal
  ): Promise<{
    url: URL;
    payload: Record<string, unknown>;
    item: SkillMarketItem;
  }> {
    validateRef(ref);
    const url = new URL(`/api/v1/skills/${encodeURIComponent(ref.slug)}`, API_ORIGIN);
    url.searchParams.set('namespace', ref.namespace);
    const payload = await this.json(url, undefined, signal);
    const latest = objectValue(payload.latestVersion);
    const item = normalizeItem({
      ...objectValue(payload.skill),
      namespace: payload.namespace,
      version: latest.version,
    });
    if (!item || item.coordinate !== skillCoordinate(ref) || !item.version)
      throw new SkillMarketError('SKILL_MARKET_NOT_FOUND');
    return { url, payload, item };
  }

  /** Fetch display metadata without downloading a skill's README or package. */
  async item(ref: SkillMarketRef, signal = AbortSignal.timeout(3000)): Promise<SkillMarketItem> {
    return (await this.skill(ref, signal)).item;
  }

  /** Persist a bounded raster image from official marketplace image hosts for offline display. */
  async iconData(url: string, signal = AbortSignal.timeout(5000)): Promise<string | null> {
    const response = await this.response(new URL(url), signal, 'SKILL_MARKET_NOT_FOUND', false, false, {
      hosts: ICON_HOSTS,
      accept: 'image/png, image/jpeg, image/gif, image/webp',
    });
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (!mime || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)) {
      await response.body?.cancel();
      return null;
    }
    if (Number(response.headers.get('content-length')) > MAX_ICON_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_ICON_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      const image = Buffer.concat(chunks);
      const valid =
        (mime === 'image/png' && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
        (mime === 'image/jpeg' && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff) ||
        (mime === 'image/gif' && ['GIF87a', 'GIF89a'].includes(image.subarray(0, 6).toString('ascii'))) ||
        (mime === 'image/webp' &&
          image.subarray(0, 4).toString('ascii') === 'RIFF' &&
          image.subarray(8, 12).toString('ascii') === 'WEBP');
      return valid ? `data:${mime};base64,${image.toString('base64')}` : null;
    } catch (error) {
      await reader.cancel().catch((): void => undefined);
      throw marketError(error);
    } finally {
      reader.releaseLock();
    }
  }

  async detail(ref: SkillMarketDetailRequest): Promise<SkillMarketDetail> {
    if (ref?.language !== undefined && (typeof ref.language !== 'string' || ref.language.length > 32))
      throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
    const { url, payload, item } = await this.skill(ref);
    const readmeUrl = new URL(`${url.pathname}/file`, API_ORIGIN);
    readmeUrl.search = new URLSearchParams({
      namespace: ref.namespace,
      version: item.version,
      path: 'SKILL.md',
    }).toString();
    let readme = '';
    try {
      readme = await this.text(readmeUrl, 'SKILL_MARKET_VERSION_UNAVAILABLE', true);
    } catch (error) {
      if (error instanceof SkillMarketError && error.code === 'SKILL_MARKET_VERSION_UNAVAILABLE') throw error;
    }
    let readmeZh: string | null = null;
    if (readme && ref.language?.startsWith('zh') && payload.contentZhAvailable === true) {
      readmeUrl.searchParams.set('lang', 'zh');
      readmeZh = await this.text(readmeUrl, 'SKILL_MARKET_NOT_FOUND', true).catch((): null => null);
    }
    return {
      ...item,
      readme,
      readmeZh,
      sourceUrl: httpsUrl(objectValue(payload.skill).sourceUrl ?? objectValue(payload.skill).upstream_url),
      dependencies: declaredDependencies(readme),
      securityReports: payload.securityReports ? objectValue(payload.securityReports) : null,
    };
  }

  async manifest(ref: SkillMarketRef, version: string): Promise<PackageFile[]> {
    validateFilesRequest({ ...ref, version });
    const url = new URL(`/api/v1/skills/${encodeURIComponent(ref.slug)}/files`, API_ORIGIN);
    url.search = new URLSearchParams({ namespace: ref.namespace, version }).toString();
    const payload = await this.json(url, 'SKILL_MARKET_VERSION_UNAVAILABLE');
    if (payload.version !== version || !Array.isArray(payload.files) || payload.files.length > 15_000)
      throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
    return payload.files.map((value) => {
      const file = objectValue(value);
      const size = numberValue(file.size);
      const sha256 = textValue(file.sha256);
      if (size === null || !Number.isSafeInteger(size) || (sha256 && !/^[a-f0-9]{64}$/i.test(sha256)))
        throw new SkillMarketError('SKILL_MARKET_INVALID_PACKAGE');
      return { path: packagePath(textValue(file.path)), size, sha256: sha256 || undefined };
    });
  }

  /** Read a manifest-listed file as inert UTF-8 text; binary files have no preview. */
  async file(request: SkillMarketFileRequest): Promise<SkillMarketFileContent> {
    validateFilesRequest(request);
    let filePath: string;
    try {
      if (typeof request.path !== 'string') throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
      filePath = packagePath(request.path);
    } catch {
      throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
    }
    const manifest = await this.manifest(request, request.version);
    const expected = manifest.find((file) => file.path === filePath);
    if (!expected) throw new SkillMarketError('SKILL_MARKET_INVALID_REQUEST');
    if (expected.size > MAX_FILE_PREVIEW_BYTES) throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
    const url = new URL(`/api/v1/skills/${encodeURIComponent(request.slug)}/file`, API_ORIGIN);
    url.search = new URLSearchParams({
      namespace: request.namespace,
      version: request.version,
      path: filePath,
    }).toString();
    const response = await this.response(
      url,
      AbortSignal.timeout(15_000),
      'SKILL_MARKET_VERSION_UNAVAILABLE',
      false,
      true
    );
    if (Number(response.headers.get('content-length')) > MAX_FILE_PREVIEW_BYTES) {
      await response.body?.cancel();
      throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
    }
    const reader = response.body?.getReader();
    if (!reader && expected.size !== 0) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_FILE_PREVIEW_BYTES) throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
          chunks.push(value);
        }
      } catch (error) {
        await reader.cancel().catch((): void => undefined);
        throw marketError(error);
      } finally {
        reader.releaseLock();
      }
    }
    const data = Buffer.concat(chunks);
    if (
      data.length !== expected.size ||
      (expected.sha256 && createHash('sha256').update(data).digest('hex') !== expected.sha256.toLowerCase())
    )
      throw new SkillMarketError('SKILL_MARKET_INTEGRITY_MISMATCH');
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
    if (
      /^(?:image|audio|video|font)\//.test(mime) ||
      ['application/pdf', 'application/zip', 'application/gzip', 'application/wasm'].includes(mime) ||
      data.some((byte) => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13)
    )
      return { path: filePath, content: null };
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      return { path: filePath, content: null };
    }
    return { path: filePath, content };
  }

  async versions(ref: SkillMarketRef): Promise<SkillMarketVersion[]> {
    validateRef(ref);
    const url = new URL(`/api/v1/skills/${encodeURIComponent(ref.slug)}/versions`, API_ORIGIN);
    url.searchParams.set('namespace', ref.namespace);
    const payload = await this.json(url);
    if (!Array.isArray(payload.versions)) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
    return payload.versions.map((value) => {
      const item = objectValue(value);
      if (typeof item.version !== 'string' || !item.version)
        throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
      return {
        version: item.version,
        versionId: numberValue(item.versionId),
        createdAt: dateValue(item.createdAt),
        changelog: textValue(item.changelog),
      };
    });
  }

  async evaluation(ref: SkillMarketRef): Promise<SkillMarketEvaluation | null> {
    validateRef(ref);
    const url = new URL(`/api/v1/skills/${encodeURIComponent(ref.slug)}/evaluation`, API_ORIGIN);
    url.searchParams.set('namespace', ref.namespace);
    let payload: Record<string, unknown>;
    try {
      payload = await this.json(url);
    } catch (error) {
      if (error instanceof SkillMarketError && error.code === 'SKILL_MARKET_NOT_FOUND') return null;
      throw error;
    }
    const rawDimensions = objectValue(payload.dimensions);
    const keys: SkillMarketEvaluationDimension['key'][] = [
      'trust',
      'reliability',
      'adaptability',
      'convention',
      'effectiveness',
    ];
    const dimensions = keys.map((key): SkillMarketEvaluationDimension => {
      const dimension = rawDimensions[key];
      if (!dimension || typeof dimension !== 'object' || Array.isArray(dimension))
        throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
      const raw = objectValue(dimension);
      if (!raw.items || typeof raw.items !== 'object' || Array.isArray(raw.items))
        throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
      return {
        key,
        reason: textValue(raw.reason),
        userReason: textValue(raw.userReason),
        items: Object.entries(raw.items).map(([itemKey, value]) => {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR', undefined, true);
          const item = objectValue(value);
          const score = numberValue(item.score);
          return {
            key: itemKey,
            score: score !== null && score <= 5 ? score : null,
            reason: textValue(item.reason),
            userReason: textValue(item.userReason),
          };
        }),
      };
    });
    return {
      createdAt: dateValue(payload.createdAt),
      updatedAt: dateValue(payload.updatedAt),
      versionId: numberValue(payload.versionId),
      summary: textValue(payload.summary),
      userSummary: textValue(payload.userSummary),
      dimensions,
    };
  }

  async download(
    ref: SkillMarketRef,
    version: string,
    target: string,
    report: (progress: number | undefined) => void
  ): Promise<string> {
    validateRef(ref);
    const url = new URL('/api/v1/download', API_ORIGIN);
    url.search = new URLSearchParams({ namespace: ref.namespace, slug: ref.slug, version }).toString();
    const response = await this.response(url, AbortSignal.timeout(180_000), 'SKILL_MARKET_VERSION_UNAVAILABLE', true);
    const total = Number(response.headers.get('content-length'));
    if (Number.isFinite(total) && total > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel();
      throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new SkillMarketError('SKILL_MARKET_NETWORK_ERROR');
    const file = await fs.open(target, 'wx');
    const hash = createHash('sha256');
    let bytes = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        bytes += result.value.byteLength;
        if (bytes > MAX_DOWNLOAD_BYTES) throw new SkillMarketError('SKILL_MARKET_SIZE_LIMIT_EXCEEDED');
        hash.update(result.value);
        await file.writeFile(result.value);
        report(total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : undefined);
      }
      return hash.digest('hex');
    } catch (error) {
      await reader.cancel().catch((): void => undefined);
      throw marketError(error);
    } finally {
      reader.releaseLock();
      await file.close();
    }
  }
}
