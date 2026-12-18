/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';

type SkillAvatarProps = {
  name: string;
  iconUrl?: string | null;
  size?: number;
};

/** Show a skill's marketplace image, with a stable initial when the image is unavailable. */
const SkillAvatar: React.FC<SkillAvatarProps> = ({ name, iconUrl, size = 40 }) => {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source =
    iconUrl?.startsWith('https://') || /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(iconUrl ?? '')
      ? iconUrl
      : undefined;

  return (
    <span
      aria-hidden='true'
      className='inline-flex shrink-0 items-center justify-center overflow-hidden bg-primary-1 text-primary-6 font-bold'
      style={{ width: size, height: size, borderRadius: size / 4, fontSize: size * 0.4 }}
    >
      {source && failedSource !== source ? (
        <img
          src={source}
          alt=''
          loading='lazy'
          referrerPolicy='no-referrer'
          className='h-full w-full object-contain'
          onError={() => setFailedSource(source)}
        />
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  );
};

export default SkillAvatar;
