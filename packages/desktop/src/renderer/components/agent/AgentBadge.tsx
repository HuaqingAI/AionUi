/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { resolveAgentLogo, useAgentLogos } from '@/renderer/utils/model/agentLogo';
import { iconColors } from '@/renderer/styles/colors';
import { Robot } from '@icon-park/react';
import React, { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import ThemedLogo from './ThemedLogo';

export type AgentBadgeProps = {
  /** Agent backend type */
  backend?: string;
  /** Display name for the agent */
  agent_name?: string;
  /** Custom agent logo (SVG path or emoji string) */
  agentLogo?: string;
  /** Whether the logo is an emoji */
  agentLogoIsEmoji?: boolean;
  /** Whether the explicit assistant logo is intentionally empty. */
  agentLogoIsFallback?: boolean;
  /** Assistant ID — when provided, clicking the badge navigates to AssistantSettings */
  assistantId?: string;
};

/** Render agent logo from custom logo, backend logo, or fallback Robot icon */
export const AgentLogoIcon: React.FC<
  Pick<AgentBadgeProps, 'backend' | 'agentLogo' | 'agentLogoIsEmoji' | 'agentLogoIsFallback' | 'agent_name'> & {
    size?: number;
  }
> = ({ backend, agentLogo, agentLogoIsEmoji, agentLogoIsFallback, agent_name, size = 16 }) => {
  const logos = useAgentLogos();
  const logoContent = (() => {
    if (agentLogoIsFallback) {
      return <Robot theme='outline' size={size} fill={iconColors.primary} />;
    }
    if (agentLogo) {
      if (agentLogoIsEmoji) {
        return (
          <span className='leading-none' style={{ fontSize: size * 0.875 }}>
            {agentLogo}
          </span>
        );
      }
      return (
        <ThemedLogo
          src={agentLogo}
          alt={`${agent_name || 'agent'} logo`}
          className='block w-full h-full object-contain'
        />
      );
    }
    const logo = resolveAgentLogo(logos, { backend });
    if (logo) {
      return <ThemedLogo src={logo} alt={`${backend} logo`} className='block w-full h-full object-contain' />;
    }
    return <Robot theme='outline' size={size} fill={iconColors.primary} />;
  })();

  return (
    <span
      className='inline-flex items-center justify-center shrink-0 leading-none'
      style={{ width: size, height: size }}
    >
      {logoContent}
    </span>
  );
};

/**
 * AgentBadge - Agent identity badge (logo + name)
 *
 * When `assistantId` is provided, clicking navigates to AssistantSettings editor.
 * Otherwise renders as a static display badge.
 */
const AgentBadge: React.FC<AgentBadgeProps> = ({
  backend,
  agent_name,
  agentLogo,
  agentLogoIsEmoji,
  agentLogoIsFallback,
  assistantId,
}) => {
  const navigate = useNavigate();
  const handleClick = useCallback(() => {
    if (!assistantId) return;
    navigate(`/settings/assistants?highlight=${encodeURIComponent(assistantId)}`);
  }, [assistantId, navigate]);

  return (
    <div
      className={`flex items-center gap-2 bg-2 w-fit rounded-full px-[8px] py-[2px] ${assistantId ? 'cursor-pointer hover:bg-3' : ''}`}
      data-testid='agent-badge'
      onClick={handleClick}
    >
      <AgentLogoIcon
        backend={backend}
        agent_name={agent_name}
        agentLogo={agentLogo}
        agentLogoIsEmoji={agentLogoIsEmoji}
        agentLogoIsFallback={agentLogoIsFallback}
      />
      <span className='text-sm text-t-primary'>{agent_name || backend}</span>
    </div>
  );
};

export default AgentBadge;
