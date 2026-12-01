/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Form, Input } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import AppLogo from '@/renderer/components/layout/AppLogo';
import { getRemoteCsrfToken } from '@/common/adapter/httpBridge';
import { useAuth } from '@/renderer/hooks/context/AuthContext';
import styles from './RemotePairingPage.module.css';

const RemotePairingPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<'pairing' | 'rateLimit' | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);

  const submit = async () => {
    if (request.current) return;
    const normalizedCode = code.trim();
    if (!/^[0-9]{6}$/.test(normalizedCode)) {
      setFailure('pairing');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFailure(null);
    try {
      const status = await fetch('/api/auth/status', {
        credentials: 'same-origin',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!status.ok) throw new Error('Remote pairing is unavailable');
      const csrf = getRemoteCsrfToken();
      if (!csrf) throw new Error('Remote pairing verification is unavailable');
      const response = await fetch('/api/webui/pair', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ code: normalizedCode }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 429) {
        setFailure('rateLimit');
        return;
      }
      if (!response.ok) throw new Error('Remote pairing failed');
      await refresh();
      if (!controller.signal.aborted) await navigate('/guid', { replace: true });
    } catch {
      if (!controller.signal.aborted) setFailure('pairing');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  };

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <header className={styles.header}>
          <AppLogo className={styles.logo} />
          <h1 className={styles.title}>{t('login.pairingTitle')}</h1>
          <p className={styles.description}>{t('login.pairingDescription')}</p>
        </header>
        {failure && (
          <Alert
            className={styles.alert}
            type='error'
            content={t(failure === 'rateLimit' ? 'login.errors.tooManyAttempts' : 'login.pairingFailed')}
          />
        )}
        <Form className={styles.form} layout='vertical' onSubmit={() => void submit()}>
          <Form.Item label={t('login.pairingCodeLabel')}>
            <Input
              className={styles.input}
              aria-label={t('login.pairingCodeLabel')}
              type='text'
              inputMode='numeric'
              maxLength={6}
              autoComplete='one-time-code'
              placeholder={t('login.pairingCodePlaceholder')}
              value={code}
              disabled={pending}
              onChange={(value) => {
                setCode(value);
                setFailure(null);
              }}
            />
          </Form.Item>
          <div className={styles.actions}>
            <Button className={styles.submit} type='primary' htmlType='submit' loading={pending} disabled={pending}>
              {t(pending ? 'login.pairingConnecting' : 'login.pairingSubmit')}
            </Button>
          </div>
        </Form>
      </div>
    </main>
  );
};

export default RemotePairingPage;
