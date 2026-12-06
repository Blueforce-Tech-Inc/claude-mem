import React, { useEffect, useRef, useState } from 'react';
import { clearEeKey, writeEeKey, type EeSsoProbe } from '../ee-auth';

/**
 * Explicit colors: the global `button` rule paints every button with the
 * primary (white) text color, which made the transparent secondary buttons
 * white-on-white in the light theme. Theme variables keep both themes legible.
 */
const SECONDARY_BUTTON_STYLE: React.CSSProperties = {
  padding: '6px 12px',
  fontSize: 12.5,
  border: '1px solid var(--color-border-primary, #9ca3af)',
  borderRadius: 6,
  background: 'var(--color-bg-card-hover, #f3f4f6)',
  color: 'var(--color-text-primary, #1f2937)',
  cursor: 'pointer',
};

interface EeKeyLoginModalProps {
  open: boolean;
  /** Why the modal opened (401 vs manual), shown as the helper line. */
  reason: 'unauthorized' | 'manual';
  /** BFF SSO availability, probed when authentication is required. */
  sso?: EeSsoProbe | null;
  onClose: () => void;
  /** Called after a key is stored so the app can reload its data. */
  onKeySaved: () => void;
}

/**
 * EE-only tenant key dialog (ee branch). The X-API-Key is kept in sessionStorage
 * for the lifetime of the tab; closing the tab discards it.
 */
export function EeKeyLoginModal({ open, reason, sso, onClose, onKeySaved }: EeKeyLoginModalProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setValue('');
      // focus after the overlay paints
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  if (!open) return null;

  function submit() {
    const key = value.trim();
    if (!key) return;
    writeEeKey(key);
    onKeySaved();
    onClose();
  }

  function logout() {
    clearEeKey();
    onKeySaved();
    onClose();
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.45)',
      }}
      role="dialog"
      aria-modal="true"
      aria-label="租户 Key 登录"
    >
      <div
        style={{
          width: 'min(440px, 92vw)',
          background: 'var(--color-bg-card, #ffffff)',
          color: 'var(--color-text-primary, #1f2937)',
          border: '1px solid var(--color-border-primary, #d0d7de)',
          borderRadius: 8,
          padding: 20,
        }}
      >
        <h2 style={{ margin: 0, fontSize: 16 }}>登录后查看时间线</h2>
        <p style={{
          margin: '8px 0 0',
          fontSize: 12.5,
          lineHeight: 1.5,
          color: 'var(--color-text-secondary, #4b5563)',
        }}>
          {reason === 'unauthorized'
            ? '此 BlueCortex EE 部署需要登录（单点登录或个人 API Key）后才能加载时间线。'
            : '可使用单点登录，或输入本租户的 X-API-Key。Key 仅保存在 sessionStorage（关闭标签页即销毁），不会写入 localStorage 或 URL。'}
        </p>
        {sso?.ssoEnabled === true && (
          <a
            href="/api/sso/login?return_to=/viewer/"
            style={{
              display: 'block',
              marginTop: 14,
              padding: '9px 12px',
              fontSize: 13,
              textAlign: 'center',
              textDecoration: 'none',
              border: 'none',
              borderRadius: 6,
              background: 'var(--color-bg-button, #0969da)',
              color: '#fff',
              cursor: 'pointer',
            }}
          >
            使用单点登录（SSO）
          </a>
        )}
        <div style={{
          marginTop: 12,
          fontSize: 12,
          color: 'var(--color-text-secondary, #4b5563)',
        }}>
          {sso?.ssoEnabled === true ? '或使用 API Key（备选）：' : 'API Key：'}
          {' '}
          <a href="/tenant/#/my-keys" style={{
            color: 'var(--color-border-focus, #0969da)',
            textDecoration: 'underline',
          }}>
            登录后可自助创建个人 MCP 访问凭证
          </a>
        </div>
        <input
          ref={inputRef}
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onClose();
          }}
          placeholder="bcx_…"
          aria-label="X-API-Key"
          style={{
            width: '100%',
            marginTop: 12,
            padding: '8px 10px',
            fontSize: 13,
            fontFamily: 'ui-monospace, monospace',
            border: '1px solid var(--color-border-primary, #d0d7de)',
            borderRadius: 6,
            background: 'var(--color-bg-input, #ffffff)',
            color: 'var(--color-text-primary, #1f2937)',
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          {reason === 'manual' && (
            <button
              onClick={logout}
              style={SECONDARY_BUTTON_STYLE}
            >
              清除已存 Key 并登出
            </button>
          )}
          <button
            onClick={onClose}
            style={SECONDARY_BUTTON_STYLE}
          >
            取消
          </button>
          <button
            onClick={submit}
            disabled={!value.trim()}
            style={{
              padding: '6px 14px',
              fontSize: 12.5,
              border: 'none',
              borderRadius: 6,
              background: 'var(--color-bg-button, #0969da)',
              color: '#fff',
              cursor: value.trim() ? 'pointer' : 'not-allowed',
              opacity: value.trim() ? 1 : 0.5,
            }}
          >
            保存并重新加载
          </button>
        </div>
      </div>
    </div>
  );
}
