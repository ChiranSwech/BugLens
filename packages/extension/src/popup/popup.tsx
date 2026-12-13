import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { BugLensLogo } from '../components/BugLensLogo';
import { SettingsTopBar, UnsavedSettingsDialog } from '../components/SettingsNavigation';
import {
  DEFAULT_EXTENSION_SETTINGS,
  EXTENSION_SETTING_KEYS,
  ExtensionSettingsState,
  extractSettingsFromStorage,
  hasUnsavedSettingsChanges,
  normalizeSettingsForStorage,
} from '../shared/settingsConfig';
import { OPENAI_MODELS, CLAUDE_MODELS } from '../sidepanel/SidePanel';
import './popup.css';

type RecordingState = 'idle' | 'recording' | 'paused';
type Severity = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

const SEVERITY_LABELS: Record<Severity, { label: string; color: string }> = {
  P0: { label: 'Critical', color: '#ef4444' },
  P1: { label: 'High', color: '#f97316' },
  P2: { label: 'Medium', color: '#f59e0b' },
  P3: { label: 'Low', color: '#3b82f6' },
  P4: { label: 'Trivial', color: '#6b7280' },
};

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [severity, setSeverity] = useState<Severity>('P2');
  const [stepCount, setStepCount] = useState(0);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRestrictedPage, setIsRestrictedPage] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<ExtensionSettingsState>(DEFAULT_EXTENSION_SETTINGS);
  const [savedSettings, setSavedSettings] = useState<ExtensionSettingsState>(DEFAULT_EXTENSION_SETTINGS);
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);

  const {
    userAiProvider,
    userOpenAiModel,
    userClaudeModel,
    userCustomOpenAiModel,
    userCustomClaudeModel,
    userOpenAiKey,
    userClaudeKey,
    userJiraUrl,
    userJiraEmail,
    userJiraToken,
    userJiraProject,
    userSlackWebhook,
    userSlackChannel,
    userAzureOrg,
    userAzureProject,
    userAzurePat,
  } = settings;

  const updateSetting = useCallback(
    <K extends keyof ExtensionSettingsState>(key: K, value: ExtensionSettingsState[K]) => {
      setSettings((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const hasUnsavedChanges = useMemo(
    () => hasUnsavedSettingsChanges(settings, savedSettings),
    [settings, savedSettings]
  );

  useEffect(() => {
    // Immediately read persistent auth & BYOK state from chrome.storage.local
    chrome.storage.local.get([
      'accessToken', 'refreshToken', 'user',
      'currentSessionId', 'isPaused', 'stepCount',
      ...EXTENSION_SETTING_KEYS,
    ], (res) => {
      const loaded = extractSettingsFromStorage(res);
      setSettings(loaded);
      setSavedSettings(loaded);

      if (res.accessToken || res.refreshToken) {
        setIsAuthenticated(true);
      } else {
        setIsAuthenticated(false);
      }
      if (res.currentSessionId) {
        setRecordingState(res.isPaused ? 'paused' : 'recording');
        setStepCount(res.stepCount ?? 0);
      }
    });

    // Query background worker for live status
    chrome.runtime.sendMessage({ type: 'GET_RECORDING_STATE' }, (response) => {
      if (response) {
        if (typeof response.isAuthenticated === 'boolean') {
          setIsAuthenticated(response.isAuthenticated);
        }
        setRecordingState(response.sessionId ? (response.isPaused ? 'paused' : 'recording') : 'idle');
        setStepCount(response.stepCount ?? 0);
      }
    });

    // Listen for step count and state updates from background worker
    const messageListener = (message: any) => {
      if (message.type === 'STEP_COUNT_UPDATED') {
        setStepCount(message.payload.stepCount);
      }
      if (message.type === 'RECORDING_STATE_CHANGED') {
        const p = message.payload;
        if (typeof p.isAuthenticated === 'boolean') {
          setIsAuthenticated(p.isAuthenticated);
          if (!p.isAuthenticated) {
            setRecordingState('idle');
          }
        }
        setRecordingState(p.sessionId ? (p.isPaused ? 'paused' : 'recording') : 'idle');
        if (typeof p.stepCount === 'number') {
          setStepCount(p.stepCount);
        }
      }
    };
    chrome.runtime.onMessage.addListener(messageListener);

    // Check if current page is restricted
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url ?? '';
      const isRestricted = url.startsWith('chrome://') || 
                          url.startsWith('edge://') || 
                          url.startsWith('https://accounts.google.com') ||
                          url.startsWith('chrome-extension://');
      setIsRestrictedPage(isRestricted);
    });

    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      chrome.runtime.onMessage.removeListener(messageListener);
    };
  }, []);

  const handleLogin = useCallback(async () => {
    setError(null);
    const response = await chrome.runtime.sendMessage({ type: 'LOGIN' });
    if (response?.success) {
      setIsAuthenticated(true);
    } else {
      setError(response?.error || 'Login failed. Check background logs.');
    }
  }, []);

  const handleStartRecording = useCallback(async () => {
    setError(null);
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.id) return;

    if (isRestrictedPage) {
      setError('Recording is not available on this page for security reasons.');
      return;
    }

    const deviceFingerprint = {
      os: navigator.platform,
      browser: 'Chrome',
      browserVersion: navigator.userAgent.match(/Chrome\/([\d.]+)/)?.[1] ?? 'unknown',
      viewportWidth: tab.width ?? 1280,
      viewportHeight: tab.height ?? 800,
      devicePixelRatio: window.devicePixelRatio,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      language: navigator.language,
      url: tab.url ?? '',
      userAgent: navigator.userAgent,
    };

    try {
      const sessionResponse = await chrome.runtime.sendMessage({
        type: 'START_SESSION',
        payload: { deviceFingerprint },
      });

      if (sessionResponse?.sessionId) {
        // Immediately set recording state in Popup UI
        setRecordingState('recording');
        setStepCount(0);

        // Notify content script (with dynamic injection fallback)
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'START_RECORDING',
            payload: { sid: sessionResponse.sessionId },
          });
        } catch {
          try {
            await chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: ['content.js'],
            });
            await new Promise((r) => setTimeout(r, 100));
            await chrome.tabs.sendMessage(tab.id, {
              type: 'START_RECORDING',
              payload: { sid: sessionResponse.sessionId },
            });
          } catch (err) {
            console.warn('[Popup] Content script messaging notice:', err);
          }
        }
      } else {
        if (sessionResponse?.status === 401 || sessionResponse?.status === 403 || sessionResponse?.authExpired) {
          setIsAuthenticated(false);
          setError('Your session has expired. Please sign in with Google to continue.');
        } else {
          setError(sessionResponse?.error ?? 'Failed to start session. Please check your connection.');
        }
      }
    } catch (err) {
      console.error('[Popup] START_SESSION error:', err);
      setError('An unexpected error occurred. Please try again.');
    }
  }, [isRestrictedPage]);

  const handleOpenSidePanel = useCallback(async (desiredTab?: string) => {
    if (desiredTab) {
      await chrome.storage.local.set({ buglens_desired_tab: desiredTab }).catch(() => {});
    }
    try {
      const win = await chrome.windows.getCurrent();
      if (win.id) {
        await chrome.sidePanel.open({ windowId: win.id });
        window.close();
        return;
      }
    } catch {
      /* fallback */
    }
    await chrome.runtime.sendMessage({ type: 'OPEN_SIDE_PANEL' });
    window.close();
  }, []);

  const handleStartLocalRecording = useCallback(async () => {
    setError(null);
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab?.id) return;

    if (isRestrictedPage) {
      setError('Recording is not available on this page for security reasons.');
      return;
    }

    try {
      const sessionResponse = await chrome.runtime.sendMessage({ type: 'START_LOCAL_SESSION' });
      if (sessionResponse?.sessionId) {
        setRecordingState('recording');
        setStepCount(0);
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: 'START_RECORDING',
            payload: { sid: sessionResponse.sessionId },
          });
        } catch {
          try {
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
            await new Promise((r) => setTimeout(r, 100));
            await chrome.tabs.sendMessage(tab.id, {
              type: 'START_RECORDING',
              payload: { sid: sessionResponse.sessionId },
            });
          } catch (err) {
            console.warn('[Popup] Content script messaging notice:', err);
          }
        }
      } else {
        setError(sessionResponse?.error ?? 'Unable to start local recording.');
      }
    } catch (err) {
      console.error('[Popup] START_LOCAL_SESSION error:', err);
      setError('Failed to start local recording session.');
    }
  }, [isRestrictedPage]);

  const handleStopRecording = useCallback(async () => {
    // 1. Immediately open SidePanel before any async tick to preserve User Gesture
    try {
      const win = await chrome.windows.getCurrent();
      if (win.id) {
        await chrome.sidePanel.open({ windowId: win.id });
      }
    } catch (err) {
      console.warn('[Popup] SidePanel open warning:', err);
    }

    // 2. Reflect idle state immediately in Popup UI
    setRecordingState('idle');

    // 3. Remove recording banner & notify content scripts
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.id) {
      chrome.tabs.sendMessage(tabs[0].id, { type: 'STOP_RECORDING' }).catch(() => {});
    }

    // 4. Send END_SESSION to backend worker
    await chrome.runtime.sendMessage({ type: 'END_SESSION', payload: { status: 'COMPLETED' } });
  }, []);

  const handlePauseResume = useCallback(async () => {
    if (recordingState === 'recording') {
      setRecordingState('paused');
      await chrome.runtime.sendMessage({ type: 'PAUSE_RECORDING' });
    } else if (recordingState === 'paused') {
      setRecordingState('recording');
      await chrome.runtime.sendMessage({ type: 'RESUME_RECORDING' });
    }
  }, [recordingState]);

  const handleOpenSettings = useCallback(() => {
    setShowUnsavedPrompt(false);
    setShowSettings(true);
  }, []);

  const handleDiscardAndBack = useCallback(() => {
    setSettings(savedSettings);
    setShowUnsavedPrompt(false);
    setShowSettings(false);
    setError(null);
  }, [savedSettings]);

  const handleBackFromSettings = useCallback(() => {
    if (hasUnsavedChanges) {
      setShowUnsavedPrompt(true);
    } else {
      setShowUnsavedPrompt(false);
      setShowSettings(false);
    }
  }, [hasUnsavedChanges]);

  const handleSaveSettings = useCallback(() => {
    const normalized = normalizeSettingsForStorage(settings);
    chrome.storage.local.set(normalized, () => {
      setSettings(normalized);
      setSavedSettings(normalized);
      setShowUnsavedPrompt(false);
      setShowSettings(false);
      setError(null);
      chrome.runtime.sendMessage({ type: 'GET_RECORDING_STATE' }, (response) => {
        if (response) {
          setIsAuthenticated(response.isAuthenticated);
          setRecordingState(response.sessionId ? (response.isPaused ? 'paused' : 'recording') : 'idle');
          setStepCount(response.stepCount ?? 0);
        }
      });
    });
  }, [settings]);

  if (showSettings) {
    return (
      <div className="popup-container" style={{ maxHeight: '520px', overflowY: 'auto', paddingTop: 0 }}>
        <SettingsTopBar
          onBack={handleBackFromSettings}
          hasUnsavedChanges={hasUnsavedChanges}
          stickyBackground="var(--bg-primary)"
        />
        <UnsavedSettingsDialog
          open={showUnsavedPrompt}
          onSaveAndBack={handleSaveSettings}
          onDiscardAndBack={handleDiscardAndBack}
          onStay={() => setShowUnsavedPrompt(false)}
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '4px 0' }}>
          
          <div style={{ paddingTop: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '10px', fontWeight: 700, color: '#818cf8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>🤖 AI Providers & Models (BYOK)</span>
          </div>

          {/* Provider Selection Tabs */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Active AI Provider</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px' }}>
              {(['auto', 'openai', 'claude'] as const).map((prov) => (
                <button
                  key={prov}
                  type="button"
                  onClick={() => updateSetting('userAiProvider', prov)}
                  style={{
                    padding: '4px 6px',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontWeight: userAiProvider === prov ? 700 : 500,
                    border: userAiProvider === prov ? '1px solid #6366f1' : '1px solid var(--border)',
                    background: userAiProvider === prov ? 'rgba(99, 102, 241, 0.25)' : 'var(--bg-secondary)',
                    color: userAiProvider === prov ? '#fff' : 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  {prov === 'auto' ? 'Auto (BYOK)' : prov === 'openai' ? 'OpenAI' : 'Claude'}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            {/* OpenAI Block */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', background: 'var(--bg-secondary)', padding: '8px', borderRadius: '6px', border: '1px solid var(--border)' }}>
              <span style={{ fontSize: '10px', fontWeight: 600, color: '#818cf8' }}>OpenAI</span>
              <label className="field-label" style={{ fontSize: '9px', color: 'var(--text-muted)' }}>Model</label>
              <select
                value={userOpenAiModel}
                onChange={(e) => updateSetting('userOpenAiModel', e.target.value)}
                style={{
                  width: '100%',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border)',
                  borderRadius: '4px',
                  padding: '4px 6px',
                  color: 'var(--text-primary)',
                  fontSize: '10px',
                  outline: 'none',
                }}
              >
                {OPENAI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
              {userOpenAiModel === 'custom' && (
                <input
                  type="text"
                  value={userCustomOpenAiModel}
                  onChange={(e) => updateSetting('userCustomOpenAiModel', e.target.value)}
                  placeholder="Custom model ID..."
                  style={{
                    width: '100%',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    borderRadius: '4px',
                    padding: '4px 6px',
                    color: 'var(--text-primary)',
                    fontFamily: 'monospace',
                    fontSize: '10px',
                    outline: 'none',
                  }}
                />
              )}
              <label className="field-label" style={{ fontSize: '9px', color: 'var(--text-muted)', marginTop: '2px' }}>API Key</label>
              <input
                type="password"
                value={userOpenAiKey}
                onChange={(e) => updateSetting('userOpenAiKey', e.target.value)}
                placeholder="sk-..."
                style={{
                  width: '100%',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border)',
                  borderRadius: '4px',
                  padding: '4px 6px',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontSize: '10px',
                  outline: 'none',
                }}
              />
            </div>

            {/* Claude Block */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', background: 'var(--bg-secondary)', padding: '8px', borderRadius: '6px', border: '1px solid var(--border)' }}>
              <span style={{ fontSize: '10px', fontWeight: 600, color: '#c084fc' }}>Anthropic Claude</span>
              <label className="field-label" style={{ fontSize: '9px', color: 'var(--text-muted)' }}>Model</label>
              <select
                value={userClaudeModel}
                onChange={(e) => updateSetting('userClaudeModel', e.target.value)}
                style={{
                  width: '100%',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border)',
                  borderRadius: '4px',
                  padding: '4px 6px',
                  color: 'var(--text-primary)',
                  fontSize: '10px',
                  outline: 'none',
                }}
              >
                {CLAUDE_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
              {userClaudeModel === 'custom' && (
                <input
                  type="text"
                  value={userCustomClaudeModel}
                  onChange={(e) => updateSetting('userCustomClaudeModel', e.target.value)}
                  placeholder="Custom model ID..."
                  style={{
                    width: '100%',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border)',
                    borderRadius: '4px',
                    padding: '4px 6px',
                    color: 'var(--text-primary)',
                    fontFamily: 'monospace',
                    fontSize: '10px',
                    outline: 'none',
                  }}
                />
              )}
              <label className="field-label" style={{ fontSize: '9px', color: 'var(--text-muted)', marginTop: '2px' }}>API Key</label>
              <input
                type="password"
                value={userClaudeKey}
                onChange={(e) => updateSetting('userClaudeKey', e.target.value)}
                placeholder="sk-ant-..."
                style={{
                  width: '100%',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border)',
                  borderRadius: '4px',
                  padding: '4px 6px',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontSize: '10px',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '8px', marginTop: '2px' }}>
            <span style={{ fontSize: '10px', fontWeight: 700, color: '#818cf8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>🎟 Jira Integration</span>
          </div>

          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Jira Base Domain URL</label>
            <input
              type="text"
              value={userJiraUrl}
              onChange={(e) => updateSetting('userJiraUrl', e.target.value)}
              placeholder="https://yourcompany.atlassian.net"
              style={{
                width: '100%',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                padding: '6px 10px',
                color: 'var(--text-primary)',
                fontFamily: 'monospace',
                fontSize: '11px',
                outline: 'none'
              }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Jira Email</label>
              <input
                type="email"
                value={userJiraEmail}
                onChange={(e) => updateSetting('userJiraEmail', e.target.value)}
                placeholder="you@company.com"
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  outline: 'none'
                }}
              />
            </div>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Jira Project Key</label>
              <input
                type="text"
                value={userJiraProject}
                onChange={(e) => updateSetting('userJiraProject', e.target.value)}
                placeholder="KAN"
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontSize: '11px',
                  textTransform: 'uppercase',
                  outline: 'none'
                }}
              />
            </div>
          </div>

          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Jira API Token</label>
            <input
              type="password"
              value={userJiraToken}
              onChange={(e) => updateSetting('userJiraToken', e.target.value)}
              placeholder="ATATT3xFfGF0..."
              style={{
                width: '100%',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                padding: '6px 10px',
                color: 'var(--text-primary)',
                fontFamily: 'monospace',
                fontSize: '11px',
                outline: 'none'
              }}
            />
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '8px', marginTop: '2px' }}>
            <span style={{ fontSize: '10px', fontWeight: 700, color: '#818cf8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>💬 Slack Integration</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '8px' }}>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Slack Webhook URL</label>
              <input
                type="password"
                value={userSlackWebhook}
                onChange={(e) => updateSetting('userSlackWebhook', e.target.value)}
                placeholder="https://hooks.slack.com/services/..."
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontSize: '11px',
                  outline: 'none'
                }}
              />
            </div>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Channel</label>
              <input
                type="text"
                value={userSlackChannel}
                onChange={(e) => updateSetting('userSlackChannel', e.target.value)}
                placeholder="#bugs"
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  outline: 'none'
                }}
              />
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '8px', marginTop: '2px' }}>
            <span style={{ fontSize: '10px', fontWeight: 700, color: '#818cf8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>🔷 Azure DevOps Integration</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Org Name</label>
              <input
                type="text"
                value={userAzureOrg}
                onChange={(e) => updateSetting('userAzureOrg', e.target.value)}
                placeholder="my-org"
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  outline: 'none'
                }}
              />
            </div>
            <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Project Name</label>
              <input
                type="text"
                value={userAzureProject}
                onChange={(e) => updateSetting('userAzureProject', e.target.value)}
                placeholder="my-project"
                style={{
                  width: '100%',
                  background: 'var(--bg-secondary)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  padding: '6px 10px',
                  color: 'var(--text-primary)',
                  fontSize: '11px',
                  outline: 'none'
                }}
              />
            </div>
          </div>

          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <label className="field-label" style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Azure Personal Access Token (PAT)</label>
            <input
              type="password"
              value={userAzurePat}
              onChange={(e) => updateSetting('userAzurePat', e.target.value)}
              placeholder="PAT Token..."
              style={{
                width: '100%',
                background: 'var(--bg-secondary)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                padding: '6px 10px',
                color: 'var(--text-primary)',
                fontFamily: 'monospace',
                fontSize: '11px',
                outline: 'none'
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
            <button
              className="btn"
              onClick={handleDiscardAndBack}
              style={{ background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
            >
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={handleSaveSettings}
              style={{ background: 'linear-gradient(135deg, var(--accent) 0%, #818cf8 100%)', color: '#fff' }}
            >
              Save Configuration
            </button>
            {isAuthenticated && (
              <button
                className="btn"
                onClick={async () => {
                  await chrome.runtime.sendMessage({ type: 'LOGOUT' });
                  setIsAuthenticated(false);
                  setShowSettings(false);
                }}
                style={{ background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', marginLeft: 'auto' }}
                title="Sign out of BugLens"
              >
                Sign Out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated && recordingState === 'idle') {
    return (
      <div className="popup-container auth-screen" style={{ position: 'relative' }}>
        <button
          onClick={handleOpenSettings}
          style={{ position: 'absolute', top: 12, right: 12, background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', padding: 0 }}
          title="Settings"
          id="auth-settings-btn"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
        <div className="logo" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', margin: '0 auto 12px auto' }}>
          <BugLensLogo size={52} showText={true} showSubtitle={true} />
          <p style={{ marginTop: '6px' }}>Enterprise Bug Capture &amp; Smart Inspector</p>
        </div>
        {error && (
          <div className="error-banner" style={{ margin: '0 0 14px 0', fontSize: '11px', textAlign: 'left' }}>
            <span>{error}</span>
            <button className="error-close" onClick={() => setError(null)}>×</button>
          </div>
        )}
        <button className="btn btn-primary btn-google" onClick={handleLogin} id="login-btn">
          <svg className="google-icon" viewBox="0 0 24 24" width="18" height="18">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
          </svg>
          Continue with Google
        </button>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border)' }}>
          <button
            className="btn btn-panel"
            onClick={() => handleOpenSidePanel('inspect')}
            id="open-inspector-local-btn"
            style={{ width: '100%' }}
          >
            🎯 Open Smart Inspector
          </button>
          <button
            className="btn"
            onClick={handleStartLocalRecording}
            id="start-local-recording-btn"
            disabled={isRestrictedPage}
            style={{ width: '100%', background: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
          >
            ● Record Locally (No Sign-in)
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="popup-container">
      {/* Header */}
      <header className="popup-header">
        <BugLensLogo size={22} showText={true} />
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {isOffline && <span className="offline-badge" title="Offline — events queued">⚡ Offline</span>}
          <button
            onClick={handleOpenSettings}
            style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', display: 'flex', padding: 0 }}
            title="Settings"
            id="popup-settings-btn"
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      {/* Recording status */}
      <div className={`recording-indicator ${recordingState}`}>
        <div className="recording-dot" />
        <span>
          {recordingState === 'idle' && (isRestrictedPage ? 'Restricted Page' : 'Ready to record')}
          {recordingState === 'recording' && `Recording · ${stepCount} steps`}
          {recordingState === 'paused' && `Paused · ${stepCount} steps`}
        </span>
      </div>

      {/* Error messages */}
      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button className="error-close" onClick={() => setError(null)}>×</button>
        </div>
      )}

      {/* Severity selector */}
      {recordingState !== 'idle' && (
        <div className="severity-section">
          <label className="field-label">Bug Severity</label>
          <div className="severity-buttons" role="group" aria-label="Bug severity">
            {(Object.keys(SEVERITY_LABELS) as Severity[]).map((s) => (
              <button
                key={s}
                id={`severity-${s}`}
                className={`severity-btn ${severity === s ? 'active' : ''}`}
                style={{ '--severity-color': SEVERITY_LABELS[s].color } as React.CSSProperties}
                onClick={() => setSeverity(s)}
                aria-pressed={severity === s}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Action buttons */}
      <div className="action-buttons">
        {recordingState === 'idle' ? (
          <button 
            className="btn btn-primary btn-record" 
            onClick={handleStartRecording} 
            id="start-recording-btn"
            disabled={isRestrictedPage}
          >
            ● Start Recording
          </button>
        ) : (
          <>
            <button
              className={`btn ${recordingState === 'paused' ? 'btn-resume' : 'btn-pause'}`}
              onClick={handlePauseResume}
              id="pause-resume-btn"
            >
              {recordingState === 'paused' ? '▶ Resume' : '⏸ Pause'}
            </button>
            <button
              className="btn btn-stop"
              onClick={handleStopRecording}
              id="stop-recording-btn"
              disabled={stepCount === 0}
            >
              ■ Stop & Review
            </button>
          </>
        )}
      </div>

      {/* Side panel & Inspector shortcuts */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
        {recordingState !== 'idle' && (
          <button className="btn btn-panel" onClick={() => handleOpenSidePanel()} id="open-panel-btn">
            📋 Open Review Panel
          </button>
        )}
        <button
          className="btn btn-panel"
          onClick={() => handleOpenSidePanel('inspect')}
          id="open-inspector-btn"
        >
          🎯 Open Smart Inspector
        </button>
      </div>

      {/* Hotkey hints */}
      <div className="hotkey-hint">
        <kbd>Ctrl+I</kbd> shot · <kbd>Ctrl+Shift+P</kbd> pause · <kbd>Alt+Shift+F</kbd> freeze
      </div>
    </div>
  );
}

const root = document.getElementById('root')!;
createRoot(root).render(<App />);
