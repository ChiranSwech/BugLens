import React from 'react';
import { BugLensLogo } from './BugLensLogo';

interface SettingsTopBarProps {
  onBack: () => void;
  hasUnsavedChanges: boolean;
  stickyBackground?: string;
}

/**
 * Sticky Settings top header with a prominent Back button and unsaved-state indicator.
 */
export const SettingsTopBar: React.FC<SettingsTopBarProps> = ({
  onBack,
  hasUnsavedChanges,
  stickyBackground = 'var(--bg-primary, var(--bg2, #0f0f12))',
}) => (
  <header
    style={{
      position: 'sticky',
      top: 0,
      zIndex: 20,
      background: stickyBackground,
      borderBottom: '1px solid var(--border, #2e2e3a)',
      padding: '10px 0 8px 0',
      marginBottom: '6px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
    }}
  >
    <button
      type="button"
      id="settings-back-btn"
      onClick={onBack}
      aria-label="Go back from settings"
      title={hasUnsavedChanges ? 'Go back (unsaved changes)' : 'Go back'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        padding: '4px 9px',
        borderRadius: '6px',
        border: '1px solid var(--border, #2e2e3a)',
        background: 'var(--bg-secondary, var(--bg3, #1a1a22))',
        color: 'var(--text-primary, var(--text, #f1f0ff))',
        fontSize: '11px',
        fontWeight: 600,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      <span aria-hidden="true">←</span>
      <span>Back</span>
    </button>

      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexShrink: 0 }}>
        {hasUnsavedChanges && (
          <span
            id="settings-unsaved-badge"
            style={{
              fontSize: '10px',
              fontWeight: 600,
              color: '#fbbf24',
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              borderRadius: '999px',
              padding: '2px 7px',
              whiteSpace: 'nowrap',
            }}
          >
            Unsaved
          </span>
        )}
        <BugLensLogo size={18} showText={false} />
        <span
          style={{
            fontSize: '12px',
            fontWeight: 700,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            color: '#a5b4fc',
          }}
        >
          Settings
        </span>
      </div>
    </header>
);

interface UnsavedSettingsDialogProps {
  open: boolean;
  onSaveAndBack: () => void;
  onDiscardAndBack: () => void;
  onStay: () => void;
}

/**
 * Confirmation modal shown when navigating back from Settings with unsaved changes.
 */
export const UnsavedSettingsDialog: React.FC<UnsavedSettingsDialogProps> = ({
  open,
  onSaveAndBack,
  onDiscardAndBack,
  onStay,
}) => {
  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="unsaved-settings-title"
      aria-describedby="unsaved-settings-desc"
      onClick={onStay}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(9, 9, 14, 0.78)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '300px',
          background: 'var(--bg-secondary, var(--bg2, #16161f))',
          border: '1px solid rgba(245, 158, 11, 0.45)',
          borderRadius: '12px',
          padding: '14px',
          boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span aria-hidden="true" style={{ fontSize: '15px' }}>⚠️</span>
          <h3
            id="unsaved-settings-title"
            style={{
              margin: 0,
              fontSize: '13px',
              fontWeight: 700,
              color: 'var(--text-primary, var(--text, #f1f0ff))',
            }}
          >
            Unsaved Changes
          </h3>
        </div>

        <p
          id="unsaved-settings-desc"
          style={{
            margin: 0,
            fontSize: '11.5px',
            lineHeight: 1.45,
            color: 'var(--text-secondary, var(--text2, #a09dc0))',
          }}
        >
          You have unsaved settings changes. Save your changes before going back?
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '2px' }}>
          <button
            type="button"
            id="unsaved-save-back-btn"
            onClick={onSaveAndBack}
            style={{
              width: '100%',
              padding: '8px 12px',
              borderRadius: '7px',
              border: 'none',
              background: 'linear-gradient(135deg, var(--accent, #6366f1) 0%, #818cf8 100%)',
              color: '#fff',
              fontSize: '11.5px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Save &amp; Go Back
          </button>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <button
              type="button"
              id="unsaved-discard-back-btn"
              onClick={onDiscardAndBack}
              style={{
                padding: '7px 8px',
                borderRadius: '7px',
                border: '1px solid rgba(239, 68, 68, 0.38)',
                background: 'rgba(239, 68, 68, 0.14)',
                color: '#fca5a5',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Discard &amp; Back
            </button>

            <button
              type="button"
              id="unsaved-stay-btn"
              onClick={onStay}
              style={{
                padding: '7px 8px',
                borderRadius: '7px',
                border: '1px solid var(--border, #2e2e3a)',
                background: 'var(--bg-primary, var(--bg3, #1c1c27))',
                color: 'var(--text-secondary, var(--text2, #a09dc0))',
                fontSize: '11px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Stay
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
