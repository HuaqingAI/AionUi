/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { Lightning } from '@icon-park/react';

type SkillAvatarProps = {
  name: string;
  iconUrl?: string | null;
  builtin?: boolean;
  size?: number;
};

/** Use the shared lightning for built-in skills, otherwise show the marketplace image or initial. */
const SkillAvatar: React.FC<SkillAvatarProps> = ({ name, iconUrl, builtin = false, size = 40 }) => {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source =
    iconUrl?.startsWith('https://') || /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(iconUrl ?? '')
      ? iconUrl
      : undefined;

  let content: React.ReactNode = name.charAt(0).toUpperCase();
  if (builtin) {
    content = <Lightning theme='filled' size={size / 2} fill='rgb(var(--success-6))' />;
  } else if (source && failedSource !== source) {
    content = (
      <img
        src={source}
        alt=''
        loading='lazy'
        referrerPolicy='no-referrer'
        className='h-full w-full object-contain'
        onError={() => setFailedSource(source)}
      />
    );
  }

  return (
    <span
      aria-hidden='true'
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden font-bold ${builtin ? 'bg-[rgba(var(--success-6),0.08)] text-[rgb(var(--success-6))] shadow-sm' : 'bg-primary-1 text-primary-6'}`}
      style={{ width: size, height: size, borderRadius: size / 4, fontSize: size * 0.4 }}
    >
      {content}
    </span>
  );
};

export default SkillAvatar;
