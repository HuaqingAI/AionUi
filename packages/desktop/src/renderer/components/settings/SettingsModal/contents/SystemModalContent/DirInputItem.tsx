/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Form, Input, Tooltip } from '@arco-design/web-react';
import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Read-only display of system directory paths.
 */
const DirInputItem: React.FC<{
  label: string;
  value?: string;
}> = ({ label, value }) => {
  const { t } = useTranslation();
  const directory = value || t('settings.dirNotConfigured');

  return (
    <Form.Item label={label}>
      <Tooltip content={directory} position='top'>
        {/* Paths are code-like; keep them left-to-right under RTL. */}
        <Input aria-label={label} dir='ltr' className='rtl-text-right' value={directory} readOnly />
      </Tooltip>
    </Form.Item>
  );
};

export default DirInputItem;
