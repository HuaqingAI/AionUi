/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export type CronRuntimeOverrides = {
  backend: 'codex' | 'opencode';
  model?: string;
  thoughtLevel?: string;
  observeOnly?: true;
  validateSelection?: true;
  browserMcp?: { command: string; args: string[] };
  computerUseMcp?: { command: string; args: string[]; env: Record<string, string> };
  suppressSkillSuggestion?: true;
  /** Conversation skill names used only by the managed OpenCode transport. */
  skillNames?: string[];
};

export type CronRuntimeConfirmation = {
  backend: 'codex';
  model: string;
  thoughtLevel?: string;
};
