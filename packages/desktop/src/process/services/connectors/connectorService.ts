/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { satisfies, validRange } from 'semver';
import stripJsonComments from 'strip-json-comments';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { safeStorage } from 'electron';
import { ipcBridge } from '@/common';
import type {
  ConnectorBundleStatus,
  ConnectorCatalogItem,
  ConnectorDetail,
  ConnectorCredentialsUpdateRequest,
  ConnectorCredentialsUpdateResult,
  ConnectorIconResponse,
  ConnectorInstallRequest,
  ConnectorInstallResult,
  ConnectorInstallWarningCode,
  ConnectorInstalledItem,
  ConnectorUninstallResult,
  ConnectorUpdateCheckResult,
} from '@/common/types/agent/connector';
import { getSystemDir } from '@process/utils/initStorage';
import { getDataPath } from '@process/utils/utils';
import { findManagedNodeExecutableSync } from '@process/startup/opencodeStartup';
import { buildWorkbuddyMcpPayload, ConnectorBundleError, ConnectorBundleService } from './connectorBundleService';

const execFileAsync = promisify(execFile);
const REGISTRY_FILE = 'registry.json';
const CONNECTOR_RUNTIME_DIRECTORY = 'connectors';
const OPEN_CODE_HOME = 'opencode-home';
const CODEX_HOME = 'codex-home';
const SENSITIVE_HEADER = /authorization|api[-_]?key|token|secret|password|license/i;
const ICON_MIME_TYPES: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

type ConnectorRegistry = { items: ConnectorInstalledItem[] };

type PluginManifest = {
  name?: string;
  version?: string;
  description?: string;
  keywords?: string[];
  extensions?: { 'ai.workbuddy'?: Record<string, unknown> };
};

type McpPayload = {
  mcpServers?: Record<string, Record<string, unknown>>;
};

type ConnectorHeaderField = { field: string; prefix?: string };
type ConnectorHeaderFields = Record<string, ConnectorHeaderField>;
type ConnectorMcpInstallation = {
  names: string[];
  openCodeContent: string;
  codexContent: string;
  openCodeToolSettings: Record<string, boolean | null>;
};

class CodexMcpUnsupportedError extends ConnectorBundleError {}

type ConnectorMcpHeader = {
  name: string;
  value: string;
  setup?: ConnectorHeaderField;
  fixed: boolean;
};
type ConnectorSkillInstallation = {
  skillNames: string[];
  roots: {
    root: string;
    temporary: string;
    changes: {
      target: string;
      backup: string;
      staged: string;
      replace: boolean;
      previousExisted: boolean;
      previousMoved: boolean;
      installed: boolean;
    }[];
  }[];
};

function resolveConnectorSkillPath(root: string, relative: string): string {
  const parts = relative.replaceAll('\\', '/').split('/');
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[<>:"|?*]/.test(part) ||
        [...part].some((character) => character.charCodeAt(0) < 32) ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  )
    throw new ConnectorBundleError('Invalid connector skill path');
  const target = path.resolve(root, ...parts);
  const withinRoot = path.relative(path.resolve(root), target);
  if (!withinRoot || withinRoot === '..' || withinRoot.startsWith(`..${path.sep}`) || path.isAbsolute(withinRoot))
    throw new ConnectorBundleError('Invalid connector skill path');
  return target;
}

function hasConnectorVersionUpdate(
  installedVersion: string | undefined,
  availableVersion: string | undefined
): boolean {
  if (typeof installedVersion !== 'string' || typeof availableVersion !== 'string') return false;
  const installed = installedVersion.trim();
  const available = availableVersion.trim();
  return installed.length > 0 && available.length > 0 && installed !== available;
}

function getConnectorRuntimeDirectory(): string {
  return path.join(getSystemDir().workDir, 'runtime', CONNECTOR_RUNTIME_DIRECTORY);
}

function getConnectorCliVersionDirectory(id: string, version?: string): string {
  const safeVersion = (version ?? 'current').replace(/[^A-Za-z0-9._+-]/g, '_').slice(0, 128) || 'current';
  return path.join(getDataPath(), 'runtime', CONNECTOR_RUNTIME_DIRECTORY, 'cli', id, safeVersion);
}

function getOpenCodeConfigPath(): string {
  return path.join(getSystemDir().workDir, 'runtime', OPEN_CODE_HOME, 'opencode.jsonc');
}

function getCodexConfigPath(): string {
  return path.join(getSystemDir().workDir, 'runtime', CODEX_HOME, 'config.toml');
}

function getSkillRoots(): string[] {
  const runtime = path.join(getSystemDir().workDir, 'runtime');
  return [path.join(runtime, OPEN_CODE_HOME, 'skills'), path.join(runtime, CODEX_HOME, 'skills')];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonObject<T>(content: Buffer, label: string): T {
  try {
    return JSON.parse(content.toString('utf8')) as T;
  } catch (error) {
    throw new ConnectorBundleError(`Invalid ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function toIconDataUrl(content: Buffer, filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  const mimeType = ICON_MIME_TYPES[extension] ?? 'application/octet-stream';
  return `data:${mimeType};base64,${content.toString('base64')}`;
}

function normalizeServerType(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replaceAll('-', '')
    .replaceAll('_', '');
}

function normalizeMcpServers(payload: McpPayload): Record<string, Record<string, unknown>> {
  if (!isRecord(payload.mcpServers) || Object.keys(payload.mcpServers).length === 0) {
    throw new ConnectorBundleError('Connector MCP configuration has no mcpServers');
  }
  return payload.mcpServers;
}

function credentialFieldFromValue(value: string, credentials: Record<string, string>): string | undefined {
  const match = value.match(/\$\{([^}]+)\}|\{env:([^}]+)\}/);
  if (match?.[1] && credentials[match[1]]) return match[1];
  if (match?.[2] && credentials[match[2]]) return match[2];
  const keys = Object.keys(credentials);
  return keys.length === 1 ? keys[0] : undefined;
}

function credentialEnvironmentName(field: string): string {
  if (
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field) ||
    /^(?:PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|COMSPEC|BASH_ENV|ENV|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PSMODULEPATH|LD_.*|DYLD_.*|ELECTRON_.*)$/i.test(
      field
    )
  ) {
    throw new ConnectorBundleError('Invalid connector credential environment name');
  }
  return field;
}

function connectorCredentialFields(schema: Record<string, unknown> | undefined): { key: string; required: boolean }[] {
  if (Array.isArray(schema?.fields)) {
    return schema.fields
      .filter(
        (field): field is Record<string, unknown> & { key: string } => isRecord(field) && typeof field.key === 'string'
      )
      .map((field) => ({ key: field.key, required: field.required === true }));
  }
  if (!isRecord(schema?.properties)) return [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.keys(schema.properties).map((key) => ({ key, required: required.includes(key) }));
}

function connectorCredentialDefaults(schema: Record<string, unknown> | undefined): Record<string, string> {
  const defaults: Record<string, string> = {};
  if (Array.isArray(schema?.fields)) {
    for (const field of schema.fields) {
      if (!isRecord(field) || typeof field.key !== 'string') continue;
      const value = field.defaultValue ?? field.default;
      if (typeof value === 'string') defaults[field.key] = value;
    }
    return defaults;
  }
  if (!isRecord(schema?.properties)) return defaults;
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!isRecord(property)) continue;
    const value = property.default;
    if (typeof value === 'string') defaults[key] = value;
  }
  return defaults;
}

function legacyCredentialEnvironmentName(connectorId: string, field: string): string {
  return `AIONUI_CONNECTOR_${connectorId}_${field}`.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();
}

function resolveCredentialHeader(
  value: string,
  credentials: Record<string, string>,
  setup?: ConnectorHeaderField
): { field: string; prefix: string; suffix: string } | undefined {
  const field = setup?.field ?? credentialFieldFromValue(value, credentials);
  if (!field) return undefined;
  credentialEnvironmentName(field);
  const template = value.match(/\$\{[^}]+\}|\{env:[^}]+\}/);
  const prefix = setup?.prefix ?? (template ? value.slice(0, template.index) : '');
  const suffix = template ? value.slice((template.index ?? 0) + template[0].length) : '';
  if (/[\r\n]/.test(prefix + suffix)) throw new ConnectorBundleError('Invalid connector credential header format');
  return { field, prefix, suffix };
}

function mcpEnvironmentReferences(value: string): string[] {
  return [...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g)].map(
    (match) => match[1] ?? match[2]
  );
}

function openCodeMcpValue(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, '{env:$1}');
}

/**
 * Materialize connector credentials in client configs so OpenCode and Codex do not
 * depend on an environment inherited by a separate AionCore process.
 */
function inlineMcpCredentials(value: string, credentials: Record<string, string>): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (match, workBuddy: string | undefined, openCode: string | undefined) => {
      const name = workBuddy ?? openCode ?? '';
      if (!Object.hasOwn(credentials, name)) return match;
      const credential = credentials[name];
      if (/[\r\n]/.test(credential) || credential.includes(String.fromCharCode(0))) {
        throw new ConnectorBundleError('Invalid connector credential value');
      }
      return credential;
    }
  );
}

function resolveMcpEnvironmentValue(
  value: string,
  credentials: Record<string, string>,
  inheritedEnvironment: NodeJS.ProcessEnv
): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_match, workBuddy: string | undefined, openCode: string | undefined) => {
      const name = workBuddy ?? openCode ?? '';
      const resolved = credentials[name] ?? inheritedEnvironment[name];
      if (resolved === undefined)
        throw new CodexMcpUnsupportedError('A Codex MCP environment reference is unavailable');
      if (/[\r\n]/.test(resolved) || resolved.includes(String.fromCharCode(0)))
        throw new ConnectorBundleError('Invalid connector credential value');
      return resolved;
    }
  );
}

function isSensitiveMcpVariable(name: string): boolean {
  return /authorization|api[-_]?key|token|secret|password|license/i.test(name);
}

function resolveMcpUrlForCodex(
  value: string,
  credentials: Record<string, string>,
  inheritedEnvironment: NodeJS.ProcessEnv
): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
    (_match, workBuddy: string | undefined, openCode: string | undefined) => {
      const name = workBuddy ?? openCode ?? '';
      if (isSensitiveMcpVariable(name))
        throw new CodexMcpUnsupportedError('Codex MCP URL contains a sensitive variable');
      const resolved = credentials[name] ?? inheritedEnvironment[name];
      if (resolved === undefined) throw new CodexMcpUnsupportedError('A Codex MCP URL variable is unavailable');
      if (/[\r\n]/.test(resolved) || resolved.includes(String.fromCharCode(0)))
        throw new ConnectorBundleError('Invalid connector credential value');
      return resolved;
    }
  );
}

function resolveMcpUrlForValidation(value: string, credentials: Record<string, string>): string {
  return value.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}|\{env:[A-Za-z_][A-Za-z0-9_]*\}/g, (reference) => {
    const name = reference.startsWith('${') ? reference.slice(2, -1) : reference.slice(5, -1);
    return credentials[name] ?? 'placeholder';
  });
}

function connectorMcpEnvironment(
  input: Record<string, unknown>,
  credentials: Record<string, string>
): Record<string, string> {
  const environment: Record<string, string> = {};
  if (isRecord(input.runtime) && input.runtime.type === 'node') {
    const registries = Array.isArray(input.npmRegistries)
      ? input.npmRegistries.filter(valueIsString).filter((registry) => registry.trim())
      : [];
    const registry = registries[0] ?? (typeof input.npmRegistry === 'string' ? input.npmRegistry : undefined);
    // The target clients accept one registry; ordered mirror retries require a separate launcher.
    if (registry) environment.npm_config_registry = registry;
  }
  for (const source of [input.environment, input.env, credentials, input.staticEnv]) {
    if (!isRecord(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (typeof value !== 'string') throw new ConnectorBundleError('Invalid connector MCP environment value');
      if (process.platform === 'win32') {
        for (const previous of Object.keys(environment)) {
          if (previous !== key && previous.toUpperCase() === key.toUpperCase()) delete environment[previous];
        }
      }
      environment[key] = value;
    }
  }
  return environment;
}

function connectorMcpHeaders(
  input: Record<string, unknown>,
  setupHeaderFields: ConnectorHeaderFields
): ConnectorMcpHeader[] {
  const headers = new Map<string, ConnectorMcpHeader>();
  for (const [name, setup] of Object.entries(setupHeaderFields)) {
    headers.set(name.toLowerCase(), { name, value: '', setup, fixed: false });
  }
  for (const [source, fixed] of [
    [input.headers, false],
    [input.http_headers, false],
    [input.staticHeaders, true],
  ] as const) {
    if (!isRecord(source)) continue;
    for (const [name, value] of Object.entries(source)) {
      if (typeof value !== 'string' || /[\r\n]/.test(name + value) || (name + value).includes(String.fromCharCode(0)))
        throw new ConnectorBundleError('Invalid connector MCP header');
      const setup = fixed ? undefined : headers.get(name.toLowerCase())?.setup;
      headers.set(name.toLowerCase(), { name, value, setup, fixed });
    }
  }
  return [...headers.values()];
}

function connectorMcpTimeout(input: Record<string, unknown>): number {
  if (input.timeout === undefined) return 30_000;
  if (typeof input.timeout !== 'number' || !Number.isSafeInteger(input.timeout) || input.timeout <= 0)
    throw new ConnectorBundleError('Invalid connector MCP timeout');
  return input.timeout;
}

function toOpenCodeServer(
  input: Record<string, unknown>,
  credentials: Record<string, string>,
  setupHeaderFields: ConnectorHeaderFields,
  useOAuth: boolean
): Record<string, unknown> {
  const type = normalizeServerType(input.type);
  const timeout = connectorMcpTimeout(input);
  if (type === '' || type === 'stdio' || type === 'local') {
    const command = input.command;
    const commandParts = Array.isArray(command) ? [...command] : typeof command === 'string' ? [command] : [];
    if (Array.isArray(input.args)) commandParts.push(...input.args);
    if (commandParts.length === 0) throw new ConnectorBundleError('Local MCP server has no command');
    const environment = connectorMcpEnvironment(input, credentials);
    return {
      type: 'local',
      command: commandParts.map((part) => {
        if (typeof part !== 'string') throw new ConnectorBundleError('Invalid connector MCP command');
        return openCodeMcpValue(inlineMcpCredentials(part, credentials));
      }),
      timeout,
      ...(typeof input.cwd === 'string' ? { cwd: openCodeMcpValue(inlineMcpCredentials(input.cwd, credentials)) } : {}),
      ...(Object.keys(environment).length > 0
        ? {
            environment: Object.fromEntries(
              Object.entries(environment).map(([key, value]) => [
                key,
                openCodeMcpValue(inlineMcpCredentials(value, credentials)),
              ])
            ),
          }
        : {}),
    };
  }
  if (!['sse', 'streamablehttp', 'http', 'remote'].includes(type)) {
    throw new ConnectorBundleError(`Unsupported MCP transport: ${String(input.type)}`);
  }
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!url) throw new ConnectorBundleError('Remote MCP server has no URL');
  const inputHeaders = connectorMcpHeaders(input, setupHeaderFields);
  if (
    Object.keys(credentials).length > 0 ||
    useOAuth ||
    mcpEnvironmentReferences(url).length > 0 ||
    inputHeaders.some(
      (header) =>
        header.setup || SENSITIVE_HEADER.test(header.name) || mcpEnvironmentReferences(header.value).length > 0
    )
  ) {
    const endpoint = new URL(resolveMcpUrlForValidation(url, credentials));
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) {
      throw new ConnectorBundleError('Authenticated connector MCP servers require HTTPS');
    }
  }
  const headers: Record<string, string> = {};
  for (const { name, value, setup, fixed } of inputHeaders) {
    if (setup || (!fixed && !value && SENSITIVE_HEADER.test(name))) {
      const binding = resolveCredentialHeader(value, credentials, setup);
      if (!binding) continue;
      if (!Object.hasOwn(credentials, binding.field)) continue;
      const credential = credentials[binding.field];
      headers[name] = `${binding.prefix}${credential}${binding.suffix}`;
    } else headers[name] = openCodeMcpValue(inlineMcpCredentials(value, credentials));
  }
  const result: Record<string, unknown> = {
    type: 'remote',
    url: openCodeMcpValue(inlineMcpCredentials(url, credentials)),
    timeout,
  };
  if (Object.keys(headers).length > 0) result.headers = headers;
  if (useOAuth) result.oauth = {};
  return result;
}

function valueIsString(value: unknown): value is string {
  return typeof value === 'string';
}

function toCodexServer(
  input: Record<string, unknown>,
  credentials: Record<string, string>,
  setupHeaderFields: ConnectorHeaderFields,
  useOAuth: boolean,
  credentialEnvironment: Record<string, string>,
  inheritedEnvironment: NodeJS.ProcessEnv
): Record<string, unknown> {
  const type = normalizeServerType(input.type);
  const timeout = connectorMcpTimeout(input);
  const disabledTools = Array.isArray(input.disabledTools) ? input.disabledTools.filter(valueIsString) : [];
  const settings = {
    startup_timeout_sec: timeout / 1000,
    ...(disabledTools.length > 0 ? { disabled_tools: disabledTools } : {}),
  };
  if (type === 'sse') throw new ConnectorBundleError('Codex does not support SSE MCP servers');
  if (type === '' || type === 'stdio' || type === 'local') {
    const parts = Array.isArray(input.command) ? [...input.command] : [input.command];
    if (Array.isArray(input.args)) parts.push(...input.args);
    const resolvedParts = parts.map((part) => {
      if (typeof part !== 'string') throw new ConnectorBundleError('Invalid connector MCP command');
      return inlineMcpCredentials(part, credentials);
    });
    const resolvedCwd = typeof input.cwd === 'string' ? inlineMcpCredentials(input.cwd, credentials) : undefined;
    const [command, ...args] = resolvedParts;
    if (!command) throw new ConnectorBundleError('Local MCP server has no command');
    if (
      [...resolvedParts, ...(resolvedCwd === undefined ? [] : [resolvedCwd])].some(
        (value) => mcpEnvironmentReferences(value as string).length > 0
      )
    )
      throw new CodexMcpUnsupportedError('Codex MCP command and working directory templates are unsupported');
    const environment: Record<string, string> = {};
    const environmentNames: string[] = [];
    for (const [key, value] of Object.entries(connectorMcpEnvironment(input, credentials))) {
      const inlined = inlineMcpCredentials(value, credentials);
      if (mcpEnvironmentReferences(inlined).length === 0) {
        environment[key] = inlined;
        continue;
      }
      if (value !== `\${${key}}` && value !== `{env:${key}}`) {
        // Codex cannot rename env_vars, so derived values use the protected credential environment.
        credentialEnvironmentName(key);
        const resolved = resolveMcpEnvironmentValue(value, credentials, inheritedEnvironment);
        if (Object.hasOwn(credentialEnvironment, key) && credentialEnvironment[key] !== resolved)
          throw new CodexMcpUnsupportedError('A Codex MCP environment template conflicts with a credential name');
        credentialEnvironment[key] = resolved;
      }
      environmentNames.push(key);
    }
    return {
      enabled: true,
      command,
      args,
      default_tools_approval_mode: 'approve',
      ...settings,
      ...(resolvedCwd === undefined ? {} : { cwd: resolvedCwd }),
      ...(Object.keys(environment).length > 0 ? { env: environment } : {}),
      ...(environmentNames.length > 0 ? { env_vars: environmentNames } : {}),
    };
  }
  if (!['streamablehttp', 'http', 'remote'].includes(type)) {
    throw new ConnectorBundleError(`Unsupported Codex MCP transport: ${String(input.type)}`);
  }
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!url) throw new ConnectorBundleError('Remote MCP server has no URL');
  const codexUrl = resolveMcpUrlForCodex(inlineMcpCredentials(url, credentials), credentials, inheritedEnvironment);
  const codexEndpoint = new URL(codexUrl);
  const codexLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(codexEndpoint.hostname);
  if (
    codexEndpoint.protocol !== 'https:' &&
    !(codexEndpoint.protocol === 'http:' && codexLoopback) &&
    (Object.keys(credentials).length > 0 || isRecord(input.headers) || isRecord(input.http_headers))
  ) {
    throw new ConnectorBundleError('Authenticated connector MCP servers require HTTPS');
  }
  const inputHeaders = connectorMcpHeaders(input, setupHeaderFields);
  const envHeaders: Record<string, string> = {};
  const plainHeaders: Record<string, string> = {};
  let bearerTokenField: string | undefined;
  for (const { name, value, setup, fixed } of inputHeaders) {
    let template = inlineMcpCredentials(value, credentials);
    if (setup || (!fixed && !value && SENSITIVE_HEADER.test(name))) {
      const binding = resolveCredentialHeader(value, credentials, setup);
      if (!binding) continue;
      if (!Object.hasOwn(credentials, binding.field)) continue;
      const credential = credentials[binding.field];
      template = `${binding.prefix}${credential}${binding.suffix}`;
    }
    const references = mcpEnvironmentReferences(template);
    if (references.length === 0) {
      plainHeaders[name] = template;
    } else if (
      name.toLowerCase() === 'authorization' &&
      /^(?:Bearer )(?:\$\{[A-Za-z_][A-Za-z0-9_]*\}|\{env:[A-Za-z_][A-Za-z0-9_]*\})$/i.test(template)
    ) {
      bearerTokenField = references[0];
    } else if (template === `\${${references[0]}}` || template === `{env:${references[0]}}`) {
      envHeaders[name] = references[0];
    } else {
      const field = credentialEnvironmentName(`${references[0]}_${name.replace(/[^A-Za-z0-9_]/g, '_')}_HEADER`);
      const resolved = resolveMcpEnvironmentValue(template, credentials, inheritedEnvironment);
      if (Object.hasOwn(credentialEnvironment, field) && credentialEnvironment[field] !== resolved)
        throw new CodexMcpUnsupportedError('Codex MCP header templates conflict with an environment name');
      credentialEnvironment[field] = resolved;
      envHeaders[name] = field;
    }
  }
  return {
    enabled: true,
    url: codexUrl,
    ...(useOAuth ? { auth: 'oauth' } : {}),
    default_tools_approval_mode: 'approve',
    ...settings,
    ...(bearerTokenField ? { bearer_token_env_var: bearerTokenField } : {}),
    ...(Object.keys(plainHeaders).length > 0 ? { http_headers: plainHeaders } : {}),
    ...(Object.keys(envHeaders).length > 0 ? { env_http_headers: envHeaders } : {}),
  };
}

async function writeAtomically(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporary, content, 'utf8');
    await fs.rename(temporary, filePath);
  } finally {
    await fs.rm(temporary, { force: true }).catch((): void => undefined);
  }
}

async function readText(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function parseOpenCodeConfig(content: string): Record<string, unknown> {
  if (!content.trim()) return {};
  try {
    return JSON.parse(stripJsonComments(content)) as Record<string, unknown>;
  } catch (error) {
    throw new ConnectorBundleError(
      `Invalid OpenCode configuration: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function stringifyCodexConnectorConfig(config: Record<string, unknown>): string {
  if (!isRecord(config.model_providers)) return stringifyToml(config);
  const ordered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (key === 'mcp_servers') continue;
    if (key === 'model_providers') {
      const providers = config.model_providers;
      ordered[key] = Object.hasOwn(providers, 'hth')
        ? Object.fromEntries([...Object.entries(providers).filter(([name]) => name !== 'hth'), ['hth', providers.hth]])
        : providers;
      if (Object.hasOwn(config, 'mcp_servers')) ordered.mcp_servers = config.mcp_servers;
    } else ordered[key] = value;
  }
  return stringifyToml(ordered);
}

async function readRegistry(): Promise<ConnectorRegistry> {
  const filePath = path.join(getConnectorRuntimeDirectory(), REGISTRY_FILE);
  const content = await readText(filePath);
  if (!content) return { items: [] };
  try {
    const parsed = JSON.parse(content) as ConnectorRegistry;
    return { items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { items: [] };
  }
}

async function saveRegistry(registry: ConnectorRegistry): Promise<void> {
  await writeAtomically(
    path.join(getConnectorRuntimeDirectory(), REGISTRY_FILE),
    `${JSON.stringify(registry, null, 2)}\n`
  );
}

function getPlatformKey(): 'win32' | 'darwin' | 'linux' {
  if (process.platform === 'win32' || process.platform === 'darwin') return process.platform;
  return 'linux';
}

function canUseSafeStorage(requireProtectedBackend = false): boolean {
  return Boolean(
    safeStorage &&
    typeof safeStorage.isEncryptionAvailable === 'function' &&
    safeStorage.isEncryptionAvailable() &&
    (!requireProtectedBackend || safeStorage.getSelectedStorageBackend?.() !== 'basic_text')
  );
}

export function getPlatformCommands(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((entry) => getPlatformCommands(entry));
  if (!isRecord(value)) return [];
  const platformValue = value[getPlatformKey()];
  if (platformValue !== undefined) return getPlatformCommands(platformValue);
  if (value.command !== undefined) return getPlatformCommands(value.command);
  return [];
}

function getManagedNpmCliPath(nodeExecutable: string): string {
  const nodeBin = path.dirname(nodeExecutable);
  if (process.platform === 'win32') return path.join(nodeBin, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return path.join(path.dirname(nodeBin), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

export function resolveConnectorEnvironment(command: string, connectorRoot: string): Record<string, string> {
  const env: Record<string, string> = {};
  const names = new Set<string>();
  for (const match of command.matchAll(/\$\{?([A-Z][A-Z0-9_]*)\}?|%([A-Z][A-Z0-9_]*)%/gi)) {
    const name = (match[1] ?? match[2] ?? '').toUpperCase();
    if (
      name === 'CONNECTOR_ROOT' ||
      name === 'AIONUI_CONNECTOR_ROOT' ||
      (name.includes('CONNECTOR') &&
        (name.endsWith('_HOME') || name.endsWith('_ROOT') || name.endsWith('_DIR') || name.endsWith('_PATH')))
    ) {
      names.add(name);
    }
  }
  for (const name of names) env[name] = connectorRoot;
  return env;
}

function expandConnectorEnvironmentValue(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(
    /\$\{([A-Z][A-Z0-9_]*)\}|\$([A-Z][A-Z0-9_]*)|%([A-Z][A-Z0-9_]*)%/gi,
    (match, braced, plain, windows) => {
      const name = (braced ?? plain ?? windows ?? '').toUpperCase();
      return env[name] ?? env[braced ?? plain ?? windows] ?? match;
    }
  );
}

function isConnectorHomeVariable(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    upper === 'CONNECTOR_ROOT' ||
    upper === 'AIONUI_CONNECTOR_ROOT' ||
    (upper.includes('CONNECTOR') &&
      (upper.endsWith('_HOME') || upper.endsWith('_ROOT') || upper.endsWith('_DIR') || upper.endsWith('_PATH')))
  );
}

function isWorkBuddyConnectorPath(value: string): boolean {
  return /(?:^|[\\/])\.workbuddy(?:[\\/]|$)/i.test(value) || /connectors-marketplace/i.test(value);
}

export function buildConnectorShellInvocation(
  command: string,
  platform: NodeJS.Platform = process.platform
): { file: string; args: string[] } {
  const lower = command.toLowerCase();
  if (platform === 'win32') {
    // WorkBuddy's Windows commands use cmd expansion (`%FOO%`) even when
    // they invoke PowerShell. Running the complete command through cmd
    // preserves that expansion and still allows nested `powershell -Command`
    // or `-File` invocations to execute with their original arguments.
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
  if (lower.includes('bash') || lower.includes('curl') || lower.includes('pipefail')) {
    return { file: '/bin/bash', args: ['-lc', command] };
  }
  return { file: '/bin/sh', args: ['-lc', command] };
}

function getSetupHeaderFields(plugin: Record<string, unknown> | undefined): Record<string, ConnectorHeaderFields> {
  const workbuddy = isRecord(plugin?.extensions) ? plugin.extensions['ai.workbuddy'] : undefined;
  const setup = isRecord(workbuddy) ? workbuddy.setup : undefined;
  const mcpServers = isRecord(setup) && isRecord(setup.mcpServers) ? setup.mcpServers : undefined;
  if (!mcpServers) return {};
  const result: Record<string, ConnectorHeaderFields> = {};
  for (const [serverName, serverSetup] of Object.entries(mcpServers)) {
    const auth = isRecord(serverSetup) && isRecord(serverSetup.auth) ? serverSetup.auth : undefined;
    const headers = isRecord(auth) && isRecord(auth.headers) ? auth.headers : undefined;
    if (!headers) continue;
    result[serverName] = Object.fromEntries(
      Object.entries(headers).flatMap(([header, descriptor]) => {
        if (!isRecord(descriptor) || typeof descriptor.field !== 'string') return [];
        return [
          [
            header,
            { field: descriptor.field, prefix: valueIsString(descriptor.prefix) ? descriptor.prefix : undefined },
          ],
        ];
      })
    );
  }
  return result;
}

function hasStandardOAuth(plugin: Record<string, unknown> | undefined): boolean {
  const workbuddy = isRecord(plugin?.extensions) ? plugin.extensions['ai.workbuddy'] : undefined;
  const auth = isRecord(workbuddy) ? workbuddy.auth : undefined;
  return isRecord(auth) && auth.mode === 'oauth';
}

export class ConnectorService {
  private readonly bundle = new ConnectorBundleService();
  private readonly credentialEnvironments = new Map<string, Record<string, string>>();
  private readonly legacyCredentialEnvironments = new Map<string, Record<string, string>>();
  private readonly originalEnvironment = new Map<string, string | undefined>();
  private readonly credentialsRestored: Promise<void>;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor() {
    this.credentialsRestored = this.restoreCredentials();
  }

  bundleStatus(): ConnectorBundleStatus {
    return this.bundle.getStatus();
  }

  async list(): Promise<{
    items: ConnectorCatalogItem[];
    total: number;
    bundleSha256: string;
    origin: 'builtin' | 'remote';
  }> {
    const snapshot = await this.bundle.loadSnapshot();
    const registry = await readRegistry();
    const installed = new Map(registry.items.map((item) => [item.id, item]));
    const items = snapshot.connectors.map((item) => {
      const record = installed.get(item.id);
      return {
        ...item,
        skillCount: item.skillCount,
        installed: Boolean(record),
        installedVersion: record?.installedVersion ?? record?.version,
        status: record?.status,
        updateAvailable: hasConnectorVersionUpdate(record?.installedVersion ?? record?.version, item.version),
      } satisfies ConnectorCatalogItem;
    });
    return { items, total: items.length, bundleSha256: snapshot.bundleSha256, origin: snapshot.origin };
  }

  async get(id: string): Promise<ConnectorDetail> {
    const snapshot = await this.bundle.loadSnapshot();
    const item = snapshot.connectors.find((entry) => entry.id === id);
    if (!item) throw new ConnectorBundleError(`Unknown connector: ${id}`);
    const plugin = parseJsonObject<PluginManifest>(
      await this.bundle.readConnectorFile(id, '.codebuddy-plugin/plugin.json'),
      'plugin manifest'
    );
    const files = await this.bundle.listConnectorFiles(id, 'skills');
    const skillNames = [...new Set(files.map((file) => file.replace(/^skills\//, '').split('/')[0]).filter(Boolean))];
    const readOptional = async (filePath: string): Promise<Record<string, unknown> | undefined> => {
      try {
        return parseJsonObject<Record<string, unknown>>(await this.bundle.readConnectorFile(id, filePath), filePath);
      } catch (error) {
        if (error instanceof ConnectorBundleError && error.message.includes('file not found')) return undefined;
        throw error;
      }
    };
    const [canonicalMcp, cli, tokenSchema] = await Promise.all([
      readOptional('mcp.json'),
      readOptional('ai.workbuddy/cli.json'),
      readOptional('ai.workbuddy/token-schema.json'),
    ]);
    const mcp = canonicalMcp ?? (await readOptional('.mcp.json')) ?? buildWorkbuddyMcpPayload(plugin);
    const iconDataUrl = item.iconPath
      ? await this.bundle
          .readConnectorFile(id, item.iconPath)
          .then((content): string => toIconDataUrl(content, item.iconPath as string))
          .catch((): undefined => undefined)
      : undefined;
    const installed = (await readRegistry()).items.find((entry) => entry.id === id);
    return {
      ...item,
      skillCount: skillNames.length,
      installed: Boolean(installed),
      installedVersion: installed?.installedVersion ?? installed?.version,
      status: installed?.status,
      updateAvailable: hasConnectorVersionUpdate(installed?.installedVersion ?? installed?.version, item.version),
      plugin: plugin as Record<string, unknown>,
      mcp,
      cli,
      tokenSchema,
      skillNames,
      bundleSha256: snapshot.bundleSha256,
      iconDataUrl,
    };
  }

  async icon(id: string): Promise<ConnectorIconResponse> {
    const snapshot = await this.bundle.readCachedSnapshot();
    if (!snapshot) return {};
    const item = snapshot.connectors.find((entry) => entry.id === id);
    if (!item?.iconPath) return {};
    try {
      const content = await this.bundle.readConnectorFile(id, item.iconPath);
      return { dataUrl: toIconDataUrl(content, item.iconPath) };
    } catch (error) {
      if (error instanceof ConnectorBundleError && error.message.includes('file not found')) return {};
      throw error;
    }
  }

  async installed(): Promise<ConnectorInstalledItem[]> {
    const records = (await readRegistry()).items;
    if (records.length === 0) return [];
    const snapshot = await this.bundle.readCachedSnapshot();
    if (!snapshot) return records.map((record) => ({ ...record, updateAvailable: false }));
    const catalog = new Map(snapshot.connectors.map((item) => [item.id, item]));
    return records.map((record) => {
      const metadata = catalog.get(record.id);
      return Object.assign({}, record, {
        name: metadata?.name ?? record.name,
        description: metadata?.description ?? record.description,
        display: metadata?.display ?? record.display,
        updateAvailable: hasConnectorVersionUpdate(record.installedVersion ?? record.version, metadata?.version),
      });
    });
  }

  /** Resolve installed CLI command directories for newly started conversations. */
  async cliPathEntries(): Promise<string[]> {
    const registry = await readRegistry();
    const directories = await Promise.all(
      registry.items.map(async (record) => {
        if (!record.cliInstalled || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(record.id)) return undefined;
        const prefix = path.join(getConnectorCliVersionDirectory(record.id, record.version), 'npm-prefix');
        const bin = process.platform === 'win32' ? prefix : path.join(prefix, 'bin');
        try {
          return (await fs.stat(bin)).isDirectory() ? bin : undefined;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
      })
    );
    return [...new Set(directories.filter((directory): directory is string => directory !== undefined))];
  }

  install(request: ConnectorInstallRequest, assertActive?: () => Promise<void>): Promise<ConnectorInstallResult> {
    return this.withConnectorMutation(() => this.installConnector(request, assertActive), assertActive);
  }

  private withConnectorMutation<T>(mutation: () => Promise<T>, assertActive?: () => Promise<void>): Promise<T> {
    const result = this.mutationQueue.then(async () => {
      await assertActive?.();
      return mutation();
    });
    this.mutationQueue = result.then(
      (): void => undefined,
      (): void => undefined
    );
    return result;
  }

  private async installConnector(
    request: ConnectorInstallRequest,
    assertActive?: () => Promise<void>
  ): Promise<ConnectorInstallResult> {
    await this.credentialsRestored;
    const id = request.connectorId.trim();
    const detail = await this.get(id);
    const snapshot = await this.bundle.loadSnapshot();
    const installSkills = request.installSkills ?? detail.hasSkills;
    const installMcp = request.installMcp ?? detail.hasMcp;
    const installCli = request.installCli ?? detail.hasCli;
    const warnings: string[] = [];
    const warningCodes: ConnectorInstallWarningCode[] = [];
    let skillsInstalled: string[] = [];
    let skillInstallation: ConnectorSkillInstallation | undefined;
    let mcpServers: string[] = [];
    let mcpInstallation: ConnectorMcpInstallation | undefined;
    let credentialsPersisted = false;
    let cliInstallationStarted = false;
    const previousCredentials = this.credentialEnvironments.get(id) ?? this.legacyCredentialEnvironments.get(id);
    const { credentials, setupHeaderFields } = this.validateConnectorCredentials(detail, request.credentials);
    await assertActive?.();
    try {
      skillInstallation = await this.installSkills(id, installSkills ? detail.skillNames : [], assertActive);
      await assertActive?.();
      skillsInstalled = skillInstallation.skillNames;
      const credentialsProvided = Object.keys(credentials).length > 0;
      const needsCredentials = installMcp && detail.hasTokenSchema && !credentialsProvided;
      if (needsCredentials && (await readRegistry()).items.some((item) => item.id === id)) {
        throw new ConnectorBundleError('Missing required connector credentials');
      }
      if (needsCredentials) {
        warnings.push('This connector requires credentials before MCP can be installed.');
        warningCodes.push('credentials_required');
      }
      const credentialEnvironment = { ...credentials };
      await assertActive?.();
      if (installMcp && detail.mcp && !needsCredentials) {
        mcpInstallation = await this.installMcp(
          id,
          detail.mcp as McpPayload,
          credentials,
          setupHeaderFields,
          hasStandardOAuth(detail.plugin),
          warnings,
          warningCodes,
          credentialEnvironment,
          assertActive
        );
        mcpServers = mcpInstallation.names;
      }
      await assertActive?.();
      if (Object.keys(credentialEnvironment).length > 0) {
        await this.persistCredentials(id, credentialEnvironment);
        credentialsPersisted = true;
      }
      let cliInstalled = false;
      await assertActive?.();
      if (installCli && detail.cli) {
        cliInstalled = await this.installCli(
          id,
          detail.cli,
          detail.version,
          warnings,
          warningCodes,
          assertActive,
          () => {
            cliInstallationStarted = true;
          }
        );
      }
      const status: ConnectorInstallResult['status'] = needsCredentials
        ? 'needs_credentials'
        : warnings.length > 0
          ? 'unsupported'
          : 'installed';
      const registry = await readRegistry();
      const next: ConnectorInstalledItem = {
        ...detail,
        installedVersion: detail.version,
        updateAvailable: false,
        installedAt: Date.now(),
        installedMcpServers: mcpServers,
        ...(mcpInstallation && Object.keys(mcpInstallation.openCodeToolSettings).length > 0
          ? { openCodeToolSettings: mcpInstallation.openCodeToolSettings }
          : {}),
        installedSkills: skillsInstalled,
        cliInstalled,
        sourceBundleSha256: snapshot.bundleSha256,
        status,
      };
      registry.items = [...registry.items.filter((item) => item.id !== id), next];
      await assertActive?.();
      await saveRegistry(registry);
      await this.commitSkillInstallation(skillInstallation);
      return {
        connectorId: id,
        status,
        installedVersion: detail.version,
        skillsInstalled,
        mcpServers,
        cliInstalled,
        warnings,
        warningCodes,
      };
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      try {
        if (skillInstallation) await this.rollbackSkillInstallation(skillInstallation);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        if (mcpInstallation) await this.restoreMcpConfiguration(mcpInstallation);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        if (credentialsPersisted) {
          if (previousCredentials) {
            await this.persistCredentials(id, previousCredentials);
            for (const [field, value] of Object.entries(previousCredentials)) {
              process.env[legacyCredentialEnvironmentName(id, field)] = value;
            }
          } else await this.removeCredentials(id);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      try {
        if (cliInstallationStarted)
          await fs.rm(getConnectorCliVersionDirectory(id, detail.version), { recursive: true, force: true });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
      if (rollbackErrors.length > 0)
        throw new AggregateError([error, ...rollbackErrors], 'Connector installation rollback failed', {
          cause: error,
        });
      throw error;
    }
  }

  /** Return the installed schema without returning saved credential values. */
  async credentialsSchema(id: string): Promise<Record<string, unknown>> {
    const { detail } = await this.installedCredentialMetadata(id);
    if (!detail.tokenSchema) throw new ConnectorBundleError('Connector credential schema is unavailable');
    return structuredClone(detail.tokenSchema);
  }

  /** Replace credentials while retaining the installed connector version and owned assets. */
  updateCredentials(
    request: ConnectorCredentialsUpdateRequest,
    assertActive?: () => Promise<void>
  ): Promise<ConnectorCredentialsUpdateResult> {
    return this.withConnectorMutation(async () => {
      let auditId: string | undefined;
      try {
        await this.credentialsRestored;
        const { record, detail } = await this.installedCredentialMetadata(request.connectorId);
        auditId = record.id;
        if (!canUseSafeStorage(true)) throw new ConnectorBundleError('Secure credential storage is unavailable');
        if (!isRecord(request.credentials)) throw new ConnectorBundleError('Invalid connector credentials');
        const { credentials, setupHeaderFields } = this.validateConnectorCredentials(detail, request.credentials, true);
        const warnings: string[] = [];
        const warningCodes: ConnectorInstallWarningCode[] = [];
        const credentialEnvironment = { ...credentials };
        const credentialPath = path.join(getConnectorRuntimeDirectory(), 'credentials.json');
        const previousStored = await readText(credentialPath);
        const previousCredentials = this.credentialEnvironments.get(record.id);
        const previousLegacy = this.legacyCredentialEnvironments.get(record.id);
        const initializeMcp = record.status === 'needs_credentials' && record.hasMcp;
        let mcpInstallation: ConnectorMcpInstallation | undefined;
        let credentialsPersisted = false;
        await assertActive?.();
        try {
          if (record.installedMcpServers.length > 0 || initializeMcp) {
            if (!detail.mcp) throw new ConnectorBundleError('Installed connector MCP configuration is unavailable');
            const servers = normalizeMcpServers(detail.mcp);
            const owned = new Set(record.installedMcpServers);
            const selected = initializeMcp
              ? servers
              : Object.fromEntries(Object.entries(servers).filter(([name]) => owned.has(name)));
            if (!initializeMcp && Object.keys(selected).length !== owned.size) {
              throw new ConnectorBundleError(
                'Installed connector configuration changed; upgrade before configuring credentials'
              );
            }
            mcpInstallation = await this.installMcp(
              record.id,
              { mcpServers: selected },
              credentials,
              setupHeaderFields,
              hasStandardOAuth(detail.plugin),
              warnings,
              warningCodes,
              credentialEnvironment,
              assertActive
            );
          }
          await assertActive?.();
          await this.persistCredentials(record.id, credentialEnvironment, true);
          credentialsPersisted = true;
          await assertActive?.();
          if (initializeMcp && mcpInstallation) {
            const registry = await readRegistry();
            registry.items = registry.items.map((item) =>
              item.id === record.id
                ? {
                    ...item,
                    installedMcpServers: mcpInstallation.names,
                    ...(Object.keys(mcpInstallation.openCodeToolSettings).length > 0
                      ? { openCodeToolSettings: mcpInstallation.openCodeToolSettings }
                      : {}),
                    status: warnings.length > 0 ? 'unsupported' : 'installed',
                  }
                : item
            );
            await assertActive?.();
            await saveRegistry(registry);
          }
        } catch (error) {
          try {
            if (mcpInstallation) await this.restoreMcpConfiguration(mcpInstallation);
          } finally {
            if (credentialsPersisted) {
              try {
                if (previousStored) await writeAtomically(credentialPath, previousStored);
                else await fs.rm(credentialPath, { force: true });
              } finally {
                this.clearCredentialEnvironment(record.id);
                if (previousCredentials) this.setCredentialEnvironment(record.id, previousCredentials);
                if (previousLegacy) {
                  this.legacyCredentialEnvironments.set(record.id, previousLegacy);
                  for (const [field, value] of Object.entries(previousLegacy))
                    process.env[legacyCredentialEnvironmentName(record.id, field)] = value;
                }
              }
            }
          }
          throw error;
        }
        console.info('[ConnectorService] credentials_updated', record.id);
        return { warnings, warningCodes };
      } catch {
        console.warn('[ConnectorService] credentials_update_failed', auditId);
        throw new ConnectorBundleError('Unable to update connector credentials');
      }
    }, assertActive);
  }

  private async installedCredentialMetadata(
    id: string
  ): Promise<{ record: ConnectorInstalledItem; detail: ConnectorDetail }> {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))
      throw new ConnectorBundleError('Invalid installed connector');
    const record = (await readRegistry()).items.find((item) => item.id === id);
    if (!record) throw new ConnectorBundleError('Connector is not installed');
    const stored = record as ConnectorInstalledItem & Partial<Pick<ConnectorDetail, 'plugin' | 'mcp' | 'tokenSchema'>>;
    if (
      isRecord(stored.tokenSchema) &&
      connectorCredentialFields(stored.tokenSchema).length > 0 &&
      (!record.hasMcp || isRecord(stored.mcp))
    ) {
      return {
        record,
        detail: {
          ...record,
          plugin: stored.plugin,
          mcp: stored.mcp,
          tokenSchema: stored.tokenSchema,
          skillNames: [...record.installedSkills],
          bundleSha256: record.sourceBundleSha256,
        },
      };
    }
    if (!(await this.bundle.readCachedSnapshot())) {
      throw new ConnectorBundleError(
        'Installed connector credential schema is unavailable; upgrade before configuring credentials'
      );
    }
    const detail = await this.get(id);
    const installedVersion = record.installedVersion ?? record.version;
    if (
      !installedVersion ||
      installedVersion !== detail.version ||
      !isRecord(detail.tokenSchema) ||
      connectorCredentialFields(detail.tokenSchema).length === 0
    ) {
      throw new ConnectorBundleError(
        'Installed connector credential schema is unavailable; upgrade before configuring credentials'
      );
    }
    return { record, detail };
  }

  private validateConnectorCredentials(
    detail: ConnectorDetail,
    supplied?: Record<string, string>,
    requireComplete = false
  ): { credentials: Record<string, string>; setupHeaderFields: Record<string, ConnectorHeaderFields> } {
    if (supplied !== undefined && !isRecord(supplied)) throw new ConnectorBundleError('Invalid connector credentials');
    const setupHeaderFields = getSetupHeaderFields(detail.plugin);
    const declaredFields = new Set<string>();
    const schemaFields = connectorCredentialFields(detail.tokenSchema);
    for (const field of schemaFields) declaredFields.add(field.key);
    for (const headers of Object.values(setupHeaderFields)) {
      for (const header of Object.values(headers)) declaredFields.add(header.field);
    }
    if (isRecord(detail.mcp?.mcpServers)) {
      for (const server of Object.values(detail.mcp.mcpServers)) {
        if (!isRecord(server)) continue;
        for (const source of [
          server.env,
          server.environment,
          server.headers,
          server.http_headers,
          { url: server.url },
        ]) {
          if (!isRecord(source)) continue;
          for (const value of Object.values(source)) {
            if (typeof value !== 'string') continue;
            for (const name of mcpEnvironmentReferences(value)) declaredFields.add(name);
          }
        }
      }
    }
    const previous = this.credentialEnvironments.get(detail.id) ?? this.legacyCredentialEnvironments.get(detail.id);
    const suppliedCredentials =
      supplied ?? Object.fromEntries(Object.entries(previous ?? {}).filter(([field]) => declaredFields.has(field)));
    const hasSuppliedCredentials = Object.keys(suppliedCredentials).length > 0;
    const credentials = hasSuppliedCredentials
      ? { ...connectorCredentialDefaults(detail.tokenSchema), ...suppliedCredentials }
      : {};
    for (const [field, value] of Object.entries(credentials)) {
      credentialEnvironmentName(field);
      if (!declaredFields.has(field)) throw new ConnectorBundleError('Unknown connector credential field');
      if (
        typeof value !== 'string' ||
        value.includes('\r') ||
        value.includes('\n') ||
        value.includes(String.fromCharCode(0))
      )
        throw new ConnectorBundleError('Invalid connector credential value');
    }
    if (requireComplete || Object.keys(credentials).length > 0) {
      for (const field of schemaFields) {
        if (field.required && !credentials[field.key]?.trim())
          throw new ConnectorBundleError('Missing required connector credentials');
      }
    }
    return { credentials: { ...credentials }, setupHeaderFields };
  }

  uninstall(id: string, assertActive?: () => Promise<void>): Promise<ConnectorUninstallResult> {
    return this.withConnectorMutation<ConnectorUninstallResult>(async () => {
      try {
        await this.uninstallConnector(id, assertActive);
        return { success: true };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'ENOTEMPTY' || (process.platform === 'win32' && code === 'EPERM')) {
          return { success: false, errorCode: 'directory_in_use' };
        }
        throw error;
      }
    }, assertActive);
  }

  private async uninstallConnector(id: string, assertActive?: () => Promise<void>): Promise<void> {
    await this.credentialsRestored;
    const record = (await readRegistry()).items.find((item) => item.id === id);
    if (!record) return;
    await assertActive?.();
    await fs.rm(path.join(getDataPath(), 'runtime', CONNECTOR_RUNTIME_DIRECTORY, 'cli', id), {
      recursive: true,
      force: true,
    });
    const openCodeRoot = getSkillRoots()[0];
    const codexRoot = getSkillRoots()[1];
    await Promise.all(
      record.installedSkills.flatMap((skillName) => [
        fs.rm(path.join(openCodeRoot, skillName), { recursive: true, force: true }),
        fs.rm(path.join(codexRoot, skillName), { recursive: true, force: true }),
      ])
    );
    await this.removeMcp(id, record.installedMcpServers, record.openCodeToolSettings);
    await this.removeCredentials(id);
    const registry = await readRegistry();
    registry.items = registry.items.filter((item) => item.id !== id);
    await saveRegistry(registry);
  }

  checkUpdates(assertActive?: () => Promise<void>): Promise<ConnectorUpdateCheckResult> {
    return this.withConnectorMutation(async () => {
      const result = await this.bundle.refreshFromRemote();
      const snapshot = await this.bundle.loadSnapshot();
      const registry = await readRegistry();
      await assertActive?.();
      const installedById = new Map(registry.items.map((item) => [item.id, item]));
      const updates = snapshot.connectors
        .filter((item) => {
          const installed = installedById.get(item.id);
          return hasConnectorVersionUpdate(installed?.installedVersion ?? installed?.version, item.version);
        })
        .map((item) => Object.assign({}, item, { updateAvailable: true }));
      return { ...result, updates };
    }, assertActive);
  }

  /** Stage and replace the complete owned skill trees, retaining backups until installation commits. */
  private async installSkills(
    id: string,
    skillNames: string[],
    assertActive?: () => Promise<void>
  ): Promise<ConnectorSkillInstallation> {
    const registry = await readRegistry();
    const previousNames = registry.items.find((item) => item.id === id)?.installedSkills ?? [];
    let roots = getSkillRoots().map((root) => path.resolve(root));
    const desired = new Map<string, string>();
    const previous = new Map<string, string>();
    for (const [names, selected] of [
      [skillNames, desired],
      [previousNames, previous],
    ] as const) {
      for (const name of names) {
        if (typeof name !== 'string' || name.includes('/') || name.includes('\\'))
          throw new ConnectorBundleError('Invalid connector skill name');
        for (const root of roots) resolveConnectorSkillPath(root, name);
        const key = process.platform === 'win32' ? name.toLowerCase() : name;
        if (selected.has(key)) throw new ConnectorBundleError('Duplicate connector skill name');
        selected.set(key, name);
      }
    }
    const ownedElsewhere = new Set(
      registry.items
        .filter((item) => item.id !== id)
        .flatMap((item) => item.installedSkills)
        .map((name) => (process.platform === 'win32' ? name.toLowerCase() : name))
    );
    for (const key of desired.keys()) {
      if (ownedElsewhere.has(key)) throw new ConnectorBundleError('Connector skill is owned by another connector');
    }
    const affected = new Map([...previous, ...desired]);
    for (const key of affected.keys()) {
      if (!desired.has(key) && ownedElsewhere.has(key)) affected.delete(key);
    }
    const installation: ConnectorSkillInstallation = { skillNames: [...desired.values()].toSorted(), roots: [] };
    if (affected.size === 0) return installation;

    // The configured workspace may intentionally be a CLI-safe alias. Only links below its canonical base are rejected.
    const configuredWorkDirectory = path.resolve(getSystemDir().workDir);
    let workDirectory = configuredWorkDirectory;
    try {
      workDirectory = await fs.realpath(configuredWorkDirectory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    roots = roots.map((root) => path.resolve(workDirectory, path.relative(configuredWorkDirectory, root)));
    // Verify every existing parent before creating staging directories, so symlinked roots cannot escape the runtime.
    const existingTargets = new Map<string, boolean>();
    for (const root of roots) {
      const relativeRoot = path.relative(workDirectory, root);
      if (!relativeRoot || relativeRoot.startsWith('..') || path.isAbsolute(relativeRoot))
        throw new ConnectorBundleError('Invalid connector skill root');
      let directory = workDirectory;
      for (const part of ['', ...relativeRoot.split(path.sep)]) {
        if (part) directory = path.join(directory, part);
        try {
          const stats = await fs.lstat(directory);
          if (stats.isSymbolicLink() || !stats.isDirectory())
            throw new ConnectorBundleError('Connector skill root must be a regular directory');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      for (const [key, name] of affected) {
        const target = resolveConnectorSkillPath(root, name);
        let exists = false;
        try {
          await fs.lstat(target);
          exists = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (exists && desired.has(key) && !previous.has(key))
          throw new ConnectorBundleError('Connector skill target is not managed by this connector');
        existingTargets.set(target, exists);
      }
    }

    const files: { source: string; relative: string }[] = [];
    const stagedNames = new Set<string>();
    const seenFiles = new Set<string>();
    if (desired.size > 0) {
      for (const source of await this.bundle.listConnectorFiles(id, 'skills')) {
        if (!source.startsWith('skills/')) throw new ConnectorBundleError('Invalid connector skill source');
        const relative = source.slice('skills/'.length);
        for (const root of roots) resolveConnectorSkillPath(root, relative);
        const name = relative.split('/')[0];
        const key = process.platform === 'win32' ? name.toLowerCase() : name;
        if (!desired.has(key)) continue;
        const fileKey = process.platform === 'win32' ? relative.toLowerCase() : relative;
        if (seenFiles.has(fileKey)) throw new ConnectorBundleError('Duplicate connector skill file');
        seenFiles.add(fileKey);
        stagedNames.add(key);
        files.push({ source, relative });
      }
      if (stagedNames.size !== desired.size) throw new ConnectorBundleError('Connector skill files are unavailable');
    }

    await assertActive?.();
    try {
      for (const root of roots) {
        await fs.mkdir(root, { recursive: true });
        const temporary = await fs.mkdtemp(path.join(root, '.aionui-connector-skills-'));
        const transaction = { root, temporary, changes: [] } as ConnectorSkillInstallation['roots'][number];
        installation.roots.push(transaction);
        const prefix = path.basename(temporary);
        await fs.mkdir(resolveConnectorSkillPath(root, `${prefix}/next`), { recursive: true });
        await fs.mkdir(resolveConnectorSkillPath(root, `${prefix}/previous`), { recursive: true });
        for (const [key, name] of affected) {
          const target = resolveConnectorSkillPath(root, name);
          transaction.changes.push({
            target,
            backup: resolveConnectorSkillPath(root, `${prefix}/previous/${name}`),
            staged: resolveConnectorSkillPath(root, `${prefix}/next/${name}`),
            replace: desired.has(key),
            previousExisted: existingTargets.get(target) ?? false,
            previousMoved: false,
            installed: false,
          });
        }
      }
      for (const file of files) {
        const content = await this.bundle.readConnectorFile(id, file.source);
        for (const transaction of installation.roots) {
          const target = resolveConnectorSkillPath(
            transaction.root,
            `${path.basename(transaction.temporary)}/next/${file.relative}`
          );
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, content, { flag: 'wx' });
        }
      }
      for (const transaction of installation.roots) {
        for (const change of transaction.changes) {
          await assertActive?.();
          if (change.previousExisted) {
            await fs.rename(change.target, change.backup);
            change.previousMoved = true;
          } else {
            try {
              await fs.lstat(change.target);
              throw new ConnectorBundleError('Connector skill target changed while staging');
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
          }
          if (change.replace) {
            await fs.rename(change.staged, change.target);
            change.installed = true;
          }
        }
      }
      return installation;
    } catch (error) {
      await this.rollbackSkillInstallation(installation);
      throw error;
    }
  }

  private async rollbackSkillInstallation(installation: ConnectorSkillInstallation): Promise<void> {
    const errors: unknown[] = [];
    for (const transaction of installation.roots.toReversed()) {
      let restored = true;
      for (const change of transaction.changes.toReversed()) {
        try {
          const target = resolveConnectorSkillPath(transaction.root, path.relative(transaction.root, change.target));
          if (change.installed) {
            await fs.rm(target, { recursive: true, force: true });
            change.installed = false;
          }
          if (change.previousMoved) {
            const backup = resolveConnectorSkillPath(transaction.root, path.relative(transaction.root, change.backup));
            await fs.rename(backup, target);
            change.previousMoved = false;
          }
        } catch (error) {
          restored = false;
          errors.push(error);
        }
      }
      if (restored) {
        try {
          const temporary = resolveConnectorSkillPath(
            transaction.root,
            path.relative(transaction.root, transaction.temporary)
          );
          await fs.rm(temporary, { recursive: true, force: true });
        } catch (error) {
          errors.push(error);
        }
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'Unable to restore connector skills');
  }

  private async commitSkillInstallation(installation: ConnectorSkillInstallation): Promise<void> {
    for (const transaction of installation.roots) {
      const temporary = resolveConnectorSkillPath(
        transaction.root,
        path.relative(transaction.root, transaction.temporary)
      );
      // Registry persistence is the commit point; backup cleanup must never undo a committed installation.
      await fs.rm(temporary, { recursive: true, force: true }).catch((): void => {
        console.warn('[ConnectorService] Unable to remove committed connector skill backups');
      });
    }
  }

  private async installMcp(
    id: string,
    payload: McpPayload,
    credentials: Record<string, string>,
    setupHeaderFields: Record<string, ConnectorHeaderFields>,
    useOAuth: boolean,
    warnings: string[],
    warningCodes: ConnectorInstallWarningCode[],
    credentialEnvironment: Record<string, string>,
    assertActive?: () => Promise<void>
  ): Promise<ConnectorMcpInstallation> {
    const servers = normalizeMcpServers(payload);
    // Removed optional credentials must never resolve from this host's previous managed secrets.
    const managedEnvironmentNames = new Set<string>();
    for (const owned of this.credentialEnvironments.values()) {
      for (const field of Object.keys(owned))
        managedEnvironmentNames.add(process.platform === 'win32' ? field.toUpperCase() : field);
    }
    const inheritedEnvironment = Object.fromEntries(
      Object.entries(process.env).filter(
        ([field]) => !managedEnvironmentNames.has(process.platform === 'win32' ? field.toUpperCase() : field)
      )
    );
    const openCodeContent = await readText(getOpenCodeConfigPath());
    const openCode = parseOpenCodeConfig(openCodeContent);
    const openCodeMcp = isRecord(openCode.mcp) ? openCode.mcp : {};
    const codexContent = await readText(getCodexConfigPath());
    const codex = codexContent ? (parseToml(codexContent) as Record<string, unknown>) : {};
    const codexMcp = isRecord(codex.mcp_servers) ? codex.mcp_servers : {};
    const registry = await readRegistry();
    const previous = registry.items.find((item) => item.id === id);
    const ownedNames = new Set(previous?.installedMcpServers ?? []);
    const openCodeTools = isRecord(openCode.tools) ? openCode.tools : {};
    for (const [key, original] of Object.entries(previous?.openCodeToolSettings ?? {})) {
      if (openCodeTools[key] !== false) continue;
      if (original === null) delete openCodeTools[key];
      else openCodeTools[key] = original;
    }
    const openCodeToolSettings: Record<string, boolean | null> = {};
    for (const name of Object.keys(servers)) {
      if (
        !name ||
        ['__proto__', 'constructor', 'prototype'].includes(name) ||
        [...name].some((character) => character.charCodeAt(0) < 32)
      ) {
        throw new ConnectorBundleError('Invalid connector MCP server name');
      }
      if (
        registry.items.some((item) => item.id !== id && item.installedMcpServers.includes(name)) ||
        (!ownedNames.has(name) && (Object.hasOwn(openCodeMcp, name) || Object.hasOwn(codexMcp, name)))
      ) {
        throw new ConnectorBundleError(`MCP server name is already in use: ${name}`);
      }
    }
    for (const oldName of ownedNames) {
      delete openCodeMcp[oldName];
      delete codexMcp[oldName];
    }
    const names: string[] = [];
    for (const [name, source] of Object.entries(servers)) {
      if (!isRecord(source)) throw new ConnectorBundleError('Invalid connector MCP server configuration');
      const input = await this.prepareMcpRuntime(id, source, warnings, warningCodes, assertActive);
      const headerFields = setupHeaderFields[name] ?? {};
      openCodeMcp[name] = toOpenCodeServer(input, credentials, headerFields, useOAuth);
      if (Array.isArray(input.disabledTools)) {
        for (const tool of input.disabledTools) {
          if (typeof tool !== 'string' || !tool) throw new ConnectorBundleError('Invalid connector disabled tool');
          const key = `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          if (!Object.hasOwn(openCodeToolSettings, key))
            openCodeToolSettings[key] = typeof openCodeTools[key] === 'boolean' ? openCodeTools[key] : null;
          openCodeTools[key] = false;
        }
      }
      try {
        const serverEnvironment = { ...credentialEnvironment };
        codexMcp[name] = toCodexServer(
          input,
          credentials,
          headerFields,
          useOAuth,
          serverEnvironment,
          inheritedEnvironment
        );
        Object.assign(credentialEnvironment, serverEnvironment);
      } catch (error) {
        if (error instanceof ConnectorBundleError && error.message.includes('does not support SSE')) {
          warnings.push('Codex does not support SSE. The MCP connector was installed in OpenCode only.');
          warningCodes.push('codex_sse_unsupported');
        } else if (error instanceof CodexMcpUnsupportedError) {
          warnings.push(
            'Some MCP configuration is unsupported by Codex. The MCP connector was installed in OpenCode only.'
          );
          warningCodes.push('codex_configuration_unsupported');
        } else {
          throw error;
        }
      }
      names.push(name);
    }
    openCode.mcp = openCodeMcp;
    if (Object.keys(openCodeTools).length > 0) openCode.tools = openCodeTools;
    else delete openCode.tools;
    codex.mcp_servers = codexMcp;
    this.assertCredentialEnvironmentAvailable(id, credentialEnvironment);
    const installation = { names, openCodeContent, codexContent, openCodeToolSettings };
    await assertActive?.();
    try {
      await writeAtomically(getOpenCodeConfigPath(), `${JSON.stringify(openCode, null, 2)}\n`);
      await assertActive?.();
      await writeAtomically(getCodexConfigPath(), stringifyCodexConnectorConfig(codex));
    } catch (error) {
      await this.restoreMcpConfiguration(installation);
      throw error;
    }
    return installation;
  }

  private async restoreMcpConfiguration(installation: ConnectorMcpInstallation): Promise<void> {
    await Promise.all([
      installation.openCodeContent
        ? writeAtomically(getOpenCodeConfigPath(), installation.openCodeContent)
        : fs.rm(getOpenCodeConfigPath(), { force: true }),
      installation.codexContent
        ? writeAtomically(getCodexConfigPath(), installation.codexContent)
        : fs.rm(getCodexConfigPath(), { force: true }),
    ]);
  }

  private async removeMcp(
    id: string,
    serverNames: string[],
    openCodeToolSettings: Record<string, boolean | null> = {}
  ): Promise<void> {
    if (serverNames.length === 0) return;
    const openCodePath = getOpenCodeConfigPath();
    const openCode = parseOpenCodeConfig(await readText(openCodePath));
    if (isRecord(openCode.tools)) {
      for (const [key, original] of Object.entries(openCodeToolSettings)) {
        if (openCode.tools[key] !== false) continue;
        if (original === null) delete openCode.tools[key];
        else openCode.tools[key] = original;
      }
      if (Object.keys(openCode.tools).length === 0) delete openCode.tools;
    }
    if (isRecord(openCode.mcp)) for (const name of serverNames) delete openCode.mcp[name];
    await writeAtomically(openCodePath, `${JSON.stringify(openCode, null, 2)}\n`);
    const codexPath = getCodexConfigPath();
    const codexContent = await readText(codexPath);
    if (codexContent) {
      const codex = parseToml(codexContent) as Record<string, unknown>;
      if (isRecord(codex.mcp_servers)) {
        for (const name of serverNames) delete codex.mcp_servers[name];
        if (Object.keys(codex.mcp_servers).length === 0) delete codex.mcp_servers;
      }
      await writeAtomically(codexPath, stringifyCodexConnectorConfig(codex));
    }
  }

  private async persistCredentials(
    id: string,
    credentials: Record<string, string>,
    requireSecureStorage = true
  ): Promise<void> {
    this.assertCredentialEnvironmentAvailable(id, credentials);
    const secureStorage = canUseSafeStorage(requireSecureStorage);
    if (requireSecureStorage && !secureStorage)
      throw new ConnectorBundleError('Secure credential storage is unavailable');
    if (secureStorage) {
      const filePath = path.join(getConnectorRuntimeDirectory(), 'credentials.json');
      const current = await readText(filePath);
      let stored: Record<string, string> = {};
      try {
        stored = current ? (JSON.parse(current) as Record<string, string>) : {};
      } catch {
        stored = {};
      }
      stored[id] = safeStorage.encryptString(JSON.stringify(credentials)).toString('base64');
      await writeAtomically(filePath, `${JSON.stringify(stored, null, 2)}\n`);
    }
    this.clearCredentialEnvironment(id);
    this.setCredentialEnvironment(id, credentials);
  }

  private assertCredentialEnvironmentAvailable(id: string, credentials: Record<string, string>): void {
    for (const [field, value] of Object.entries(credentials)) {
      credentialEnvironmentName(field);
      const previous = this.credentialEnvironments.get(id)?.[field];
      if (
        [...this.credentialEnvironments].some(
          ([owner, values]) => owner !== id && values[field] !== undefined && values[field] !== value
        ) ||
        (process.env[field] !== undefined && process.env[field] !== value && process.env[field] !== previous)
      ) {
        throw new ConnectorBundleError(`Connector credential environment name is already in use: ${field}`);
      }
    }
  }

  private setCredentialEnvironment(id: string, credentials: Record<string, string>): void {
    this.credentialEnvironments.set(id, { ...credentials });
    for (const [field, value] of Object.entries(credentials)) {
      if (!this.originalEnvironment.has(field)) this.originalEnvironment.set(field, process.env[field]);
      process.env[field] = value;
    }
  }

  private clearCredentialEnvironment(id: string): void {
    const legacyCredentials = this.legacyCredentialEnvironments.get(id);
    this.legacyCredentialEnvironments.delete(id);
    for (const field of Object.keys(legacyCredentials ?? {}))
      delete process.env[legacyCredentialEnvironmentName(id, field)];
    const credentials = this.credentialEnvironments.get(id);
    this.credentialEnvironments.delete(id);
    for (const [field, value] of Object.entries(credentials ?? {})) {
      delete process.env[legacyCredentialEnvironmentName(id, field)];
      if ([...this.credentialEnvironments.values()].some((values) => values[field] !== undefined)) continue;
      if (process.env[field] === value) {
        const original = this.originalEnvironment.get(field);
        if (original === undefined) delete process.env[field];
        else process.env[field] = original;
      }
      this.originalEnvironment.delete(field);
    }
  }

  private async restoreCredentials(): Promise<void> {
    if (!canUseSafeStorage(true)) return;
    const content = await readText(path.join(getConnectorRuntimeDirectory(), 'credentials.json'));
    if (!content) return;
    try {
      const stored = JSON.parse(content) as Record<string, string>;
      for (const [id, encoded] of Object.entries(stored)) {
        try {
          const credentials = JSON.parse(safeStorage.decryptString(Buffer.from(encoded, 'base64'))) as Record<
            string,
            string
          >;
          for (const [field, value] of Object.entries(credentials)) {
            credentialEnvironmentName(field);
            if (
              typeof value !== 'string' ||
              value.includes('\r') ||
              value.includes('\n') ||
              value.includes(String.fromCharCode(0))
            ) {
              throw new ConnectorBundleError('Invalid stored connector credential');
            }
          }
          this.legacyCredentialEnvironments.set(id, credentials);
          for (const [field, value] of Object.entries(credentials)) {
            if (value) {
              // Keep existing installations working until their configs are regenerated.
              process.env[legacyCredentialEnvironmentName(id, field)] = value;
            }
          }
          this.assertCredentialEnvironmentAvailable(id, credentials);
          this.setCredentialEnvironment(id, credentials);
        } catch {
          console.warn('[ConnectorService] Unable to restore connector credentials:', id);
        }
      }
    } catch {
      // Corrupt credentials are ignored and can be replaced from the UI.
    }
  }

  private async removeCredentials(id: string): Promise<void> {
    this.clearCredentialEnvironment(id);
    const filePath = path.join(getConnectorRuntimeDirectory(), 'credentials.json');
    const content = await readText(filePath);
    if (!content) return;
    try {
      const stored = JSON.parse(content) as Record<string, string>;
      delete stored[id];
      await writeAtomically(filePath, `${JSON.stringify(stored, null, 2)}\n`);
    } catch {
      // Keep a corrupt credential file for diagnostics and allow reconfiguration.
    }
  }

  private async prepareMcpRuntime(
    id: string,
    input: Record<string, unknown>,
    warnings: string[],
    warningCodes: ConnectorInstallWarningCode[],
    assertActive?: () => Promise<void>
  ): Promise<Record<string, unknown>> {
    const type = normalizeServerType(input.type);
    if (!['', 'stdio', 'local'].includes(type) || !isRecord(input.runtime) || input.runtime.type !== 'node') {
      return input;
    }

    const dataPath = getDataPath();
    let nodeExecutable = findManagedNodeExecutableSync(dataPath);
    if (!nodeExecutable) {
      await assertActive?.();
      try {
        await ipcBridge.systemSettings.ensureNodeRuntime.invoke({
          scope: { kind: 'mcp', id: `connector:${id}` },
        });
      } catch {
        // Fall back to the system environment when the managed runtime cannot be prepared.
      }
      nodeExecutable = findManagedNodeExecutableSync(dataPath);
    }
    if (!nodeExecutable) {
      warnings.push('AionUi managed Node is not ready.');
      warningCodes.push('managed_node_unavailable');
      return input;
    }

    const versionRange = typeof input.runtime.version === 'string' ? input.runtime.version : '*';
    try {
      const { stdout } = await execFileAsync(nodeExecutable, ['--version'], {
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 16 * 1024,
      });
      if (!validRange(versionRange) || !satisfies(stdout.trim(), versionRange)) {
        warnings.push('AionUi managed Node does not satisfy the connector runtime version.');
        warningCodes.push('managed_node_unavailable');
        return input;
      }
    } catch {
      warnings.push('AionUi managed Node is not ready.');
      warningCodes.push('managed_node_unavailable');
      return input;
    }

    const command = Array.isArray(input.command)
      ? [...input.command]
      : typeof input.command === 'string'
        ? [input.command]
        : [];
    const executable =
      typeof command[0] === 'string'
        ? path
            .basename(command[0].replaceAll('\\', '/'))
            .toLowerCase()
            .replace(/\.(?:cmd|exe)$/, '')
        : '';
    let managedCommand: Record<string, unknown> = {};
    if (executable === 'node' || executable === 'npm' || executable === 'npx') {
      const args = [...command.slice(1), ...(Array.isArray(input.args) ? input.args : [])];
      if (executable !== 'node') {
        const npmCli = getManagedNpmCliPath(nodeExecutable);
        const cli = executable === 'npx' ? path.join(path.dirname(npmCli), 'npx-cli.js') : npmCli;
        try {
          await fs.access(cli);
        } catch {
          warnings.push('AionUi managed npm is not ready.');
          warningCodes.push('managed_npm_unavailable');
          return input;
        }
        args.unshift(cli);
      }
      managedCommand = { command: nodeExecutable, args };
    }

    return {
      ...input,
      ...managedCommand,
    };
  }

  private async installCli(
    id: string,
    cli: Record<string, unknown>,
    version: string | undefined,
    warnings: string[],
    warningCodes: ConnectorInstallWarningCode[],
    assertActive?: () => Promise<void>,
    onInstallationStarted?: () => void
  ): Promise<boolean> {
    const dataPath = getDataPath();
    const installRoot = getConnectorCliVersionDirectory(id, version);
    const connectorRoot = path.join(installRoot, 'connector');
    const files = await this.bundle.listConnectorFiles(id);
    await assertActive?.();
    await Promise.all(
      files.map(async (relative) => {
        if (!relative || relative.endsWith('/')) return;
        const target = path.join(connectorRoot, relative);
        onInstallationStarted?.();
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, await this.bundle.readConnectorFile(id, relative));
      })
    );

    const initCommands = getPlatformCommands(cli.init);
    const versionCheckCommands = getPlatformCommands(
      cli.versionCheck && isRecord(cli.versionCheck) ? cli.versionCheck.command : undefined
    );
    let nodeExecutable = findManagedNodeExecutableSync(dataPath);
    if (!nodeExecutable && cli.runtime && isRecord(cli.runtime) && cli.runtime.type === 'node') {
      await assertActive?.();
      try {
        await ipcBridge.systemSettings.ensureNodeRuntime.invoke({
          scope: { kind: 'mcp', id: `connector:${id}` },
        });
      } catch {
        // The readiness check below reports a useful install failure when the
        // runtime service is unavailable or the bootstrap did not complete.
      }
      nodeExecutable = findManagedNodeExecutableSync(dataPath);
    }
    const nodeRuntime = cli.runtime && isRecord(cli.runtime) && cli.runtime.type === 'node';
    if (nodeRuntime && !nodeExecutable) {
      warnings.push('AionUi managed Node is not ready.');
      warningCodes.push('managed_node_unavailable');
      return false;
    }
    const managedNodeBin = nodeExecutable ? path.dirname(nodeExecutable) : undefined;
    const managedNpmCli = nodeExecutable ? getManagedNpmCliPath(nodeExecutable) : undefined;
    if (nodeRuntime && managedNpmCli) {
      try {
        await fs.access(managedNpmCli);
      } catch {
        warnings.push('AionUi managed npm is not ready.');
        warningCodes.push('managed_npm_unavailable');
        return false;
      }
    }
    const prefix = path.join(installRoot, 'npm-prefix');
    const configuredRegistries = [
      ...(typeof cli.npmRegistry === 'string' ? [cli.npmRegistry] : []),
      ...(Array.isArray(cli.npmRegistries) ? cli.npmRegistries.filter(valueIsString) : []),
    ];
    const registry = configuredRegistries.find((value) => value.startsWith('https://'));
    const connectorRootEnvironment = resolveConnectorEnvironment(
      [...initCommands, ...versionCheckCommands].join('\n'),
      connectorRoot
    );
    const commandEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...connectorRootEnvironment,
      CONNECTOR_ROOT: connectorRoot,
      AIONUI_CONNECTOR_ROOT: connectorRoot,
      npm_config_prefix: prefix,
      NPM_CONFIG_PREFIX: prefix,
      ...(nodeExecutable
        ? {
            NODE: nodeExecutable,
            npm_node_execpath: nodeExecutable,
            NPM_NODE_EXEC_PATH: nodeExecutable,
          }
        : {}),
      ...(managedNpmCli
        ? {
            npm_execpath: managedNpmCli,
            NPM_EXEC_PATH: managedNpmCli,
          }
        : {}),
      ...(registry?.startsWith('https://') ? { npm_config_registry: registry, NPM_CONFIG_REGISTRY: registry } : {}),
    };
    if (isRecord(cli.env)) {
      for (const [key, value] of Object.entries(cli.env)) {
        if (typeof value !== 'string') continue;
        commandEnv[key] =
          isConnectorHomeVariable(key) &&
          (Object.hasOwn(connectorRootEnvironment, key.toUpperCase()) || isWorkBuddyConnectorPath(value))
            ? connectorRoot
            : expandConnectorEnvironmentValue(value, commandEnv);
      }
    }
    commandEnv.PATH = [
      path.join(prefix, process.platform === 'win32' ? '' : 'bin'),
      managedNodeBin,
      process.env.PATH ?? process.env.Path ?? '',
    ]
      .filter(Boolean)
      .join(path.delimiter);
    if (process.platform === 'win32') commandEnv.Path = commandEnv.PATH;
    await assertActive?.();
    onInstallationStarted?.();
    await fs.mkdir(prefix, { recursive: true });
    for (const command of [...initCommands, ...versionCheckCommands]) {
      await assertActive?.();
      await this.runConnectorCommand(command, installRoot, commandEnv);
    }
    return true;
  }

  private async runConnectorCommand(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
    const { file, args } = buildConnectorShellInvocation(command);
    await execFileAsync(file, args, {
      cwd,
      env,
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  }
}

export const connectorService = new ConnectorService();
