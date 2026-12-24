/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { openExternalUrl } from '@/renderer/utils/platform';
import { Input, Link, Message, Modal } from '@arco-design/web-react';
import React, { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './ConnectorMarket.module.css';
import { replaceConnectorBrand } from './localization';

type CredentialField = Record<string, unknown> & { key: string };

const localizedSchemaText = (value: Record<string, unknown>, key: string, language: string): string => {
  const localizedKey = `${key}_${language.toLowerCase().startsWith('zh') ? 'zh' : 'en'}`;
  const localized = value[localizedKey];
  if (typeof localized === 'string' && localized.trim()) return replaceConnectorBrand(localized);
  const fallback = value[key];
  return typeof fallback === 'string' ? replaceConnectorBrand(fallback) : '';
};

/** Normalize the field and JSON Schema formats used by connector credential metadata. */
export const getConnectorCredentialFields = (schema: Record<string, unknown>): CredentialField[] => {
  if (Array.isArray(schema.fields)) {
    return schema.fields.filter(
      (field): field is CredentialField =>
        typeof field === 'object' &&
        field !== null &&
        !Array.isArray(field) &&
        typeof field.key === 'string' &&
        Boolean(field.key.trim())
    );
  }
  if (!schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) return [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).flatMap(([key, value]): CredentialField[] => {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) return [];
    const field = value as Record<string, unknown>;
    return [{ ...field, key, label: field.label ?? field.title ?? key, required: required.includes(key) }];
  });
};

/** Collect new credentials without reading or retaining previously stored secrets. */
const ConnectorCredentialsModal: React.FC<{
  schema: Record<string, unknown>;
  onCancel: () => void;
  onSubmit: (credentials: Record<string, string>) => Promise<void>;
  submitText?: string;
  submitError?: string;
}> = ({ schema, onCancel, onSubmit, submitText, submitError }) => {
  const { t, i18n } = useTranslation();
  const fields = useMemo(() => getConnectorCredentialFields(schema), [schema]);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.flatMap((field) => {
        const value = field.defaultValue ?? field.default;
        return typeof value === 'string' ? [[field.key, value]] : [];
      })
    )
  );
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const title = localizedSchemaText(schema, 'title', i18n.language);
  const description = localizedSchemaText(schema, 'description', i18n.language);
  const docLabel = localizedSchemaText(schema, 'docLabel', i18n.language);
  const docUrl = typeof schema.docUrl === 'string' && /^https?:\/\//i.test(schema.docUrl) ? schema.docUrl : '';

  const cancel = (): void => {
    if (submittingRef.current) return;
    setValues({});
    onCancel();
  };
  const submit = async (): Promise<void> => {
    if (submittingRef.current || fields.length === 0) return;
    if (fields.some((field) => field.required === true && !values[field.key]?.trim())) {
      Message.error(t('settings.connectorMarket.credentialsRequired'));
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onSubmit(values);
      setValues({});
      onCancel();
    } catch {
      Message.error(submitError ?? t('common.saveFailed'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible
      unmountOnExit
      className={styles.credentialsModal}
      title={title || t('settings.connectorMarket.credentialsTitle')}
      confirmLoading={submitting}
      okText={submitText ?? t('common.save')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: submitting || fields.length === 0 }}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      maskClosable={!submitting}
      escToExit={!submitting}
      onCancel={cancel}
      onOk={() => void submit()}
    >
      <div className='flex flex-col gap-12px'>
        {description ? <div className='text-13px text-t-secondary'>{description}</div> : null}
        {docUrl ? (
          <Link
            href={docUrl}
            hoverable={false}
            className={`${styles.credentialsHelpLink} self-start text-13px hover:underline`}
            onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(docUrl).catch((): void => undefined);
            }}
          >
            {docLabel || docUrl}
          </Link>
        ) : null}
        {fields.length === 0 ? (
          <div role='alert' className='text-13px text-t-secondary'>
            {t('settings.connectorMarket.credentialsUnavailable')}
          </div>
        ) : null}
        {fields.map((field) => {
          const label = localizedSchemaText(field, 'label', i18n.language) || field.key;
          const placeholder = localizedSchemaText(field, 'placeholder', i18n.language);
          const help = localizedSchemaText(field, 'description', i18n.language);
          const isPassword = field.type === 'password' || field.format === 'password' || field.writeOnly === true;
          const inputProps = {
            value: values[field.key] ?? '',
            placeholder,
            'aria-label': label,
            'aria-required': field.required === true,
            autoComplete: 'off',
            disabled: submitting,
            onChange: (value: string): void => setValues((current) => ({ ...current, [field.key]: value })),
          };
          return (
            <div key={field.key}>
              <div className='text-13px mb-6px'>
                {label}
                {field.required === true ? <span className='text-danger-6 ms-4px'>*</span> : null}
              </div>
              {isPassword ? <Input.Password {...inputProps} /> : <Input {...inputProps} />}
              {help ? <div className='text-12px text-t-secondary mt-4px'>{help}</div> : null}
            </div>
          );
        })}
      </div>
    </Modal>
  );
};

export default ConnectorCredentialsModal;
