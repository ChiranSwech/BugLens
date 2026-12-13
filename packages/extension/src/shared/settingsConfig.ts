export type ExtensionAiProvider = 'auto' | 'openai' | 'claude';

export interface ExtensionSettingsState {
  userAiProvider: ExtensionAiProvider;
  userOpenAiModel: string;
  userClaudeModel: string;
  userCustomOpenAiModel: string;
  userCustomClaudeModel: string;
  userOpenAiKey: string;
  userClaudeKey: string;
  userJiraUrl: string;
  userJiraEmail: string;
  userJiraToken: string;
  userJiraProject: string;
  userSlackWebhook: string;
  userSlackChannel: string;
  userAzureOrg: string;
  userAzureProject: string;
  userAzurePat: string;
}

export const DEFAULT_EXTENSION_SETTINGS: ExtensionSettingsState = {
  userAiProvider: 'auto',
  userOpenAiModel: 'gpt-4o-mini',
  userClaudeModel: 'claude-3-5-haiku-20241022',
  userCustomOpenAiModel: '',
  userCustomClaudeModel: '',
  userOpenAiKey: '',
  userClaudeKey: '',
  userJiraUrl: '',
  userJiraEmail: '',
  userJiraToken: '',
  userJiraProject: '',
  userSlackWebhook: '',
  userSlackChannel: '',
  userAzureOrg: '',
  userAzureProject: '',
  userAzurePat: '',
};

export const EXTENSION_SETTING_KEYS: readonly (keyof ExtensionSettingsState)[] = [
  'userAiProvider',
  'userOpenAiModel',
  'userClaudeModel',
  'userCustomOpenAiModel',
  'userCustomClaudeModel',
  'userOpenAiKey',
  'userClaudeKey',
  'userJiraUrl',
  'userJiraEmail',
  'userJiraToken',
  'userJiraProject',
  'userSlackWebhook',
  'userSlackChannel',
  'userAzureOrg',
  'userAzureProject',
  'userAzurePat',
];

function isValidProvider(val: unknown): val is ExtensionAiProvider {
  return val === 'auto' || val === 'openai' || val === 'claude';
}

/**
 * Extracts typed settings from raw chrome.storage.local result, falling back to defaults.
 */
export function extractSettingsFromStorage(raw: Record<string, unknown> | undefined | null): ExtensionSettingsState {
  const source = raw ?? {};
  const str = (key: Exclude<keyof ExtensionSettingsState, 'userAiProvider'>): string =>
    typeof source[key] === 'string' ? (source[key] as string) : DEFAULT_EXTENSION_SETTINGS[key];

  return {
    userAiProvider: isValidProvider(source.userAiProvider)
      ? source.userAiProvider
      : DEFAULT_EXTENSION_SETTINGS.userAiProvider,
    userOpenAiModel: str('userOpenAiModel') || DEFAULT_EXTENSION_SETTINGS.userOpenAiModel,
    userClaudeModel: str('userClaudeModel') || DEFAULT_EXTENSION_SETTINGS.userClaudeModel,
    userCustomOpenAiModel: str('userCustomOpenAiModel'),
    userCustomClaudeModel: str('userCustomClaudeModel'),
    userOpenAiKey: str('userOpenAiKey'),
    userClaudeKey: str('userClaudeKey'),
    userJiraUrl: str('userJiraUrl'),
    userJiraEmail: str('userJiraEmail'),
    userJiraToken: str('userJiraToken'),
    userJiraProject: str('userJiraProject'),
    userSlackWebhook: str('userSlackWebhook'),
    userSlackChannel: str('userSlackChannel'),
    userAzureOrg: str('userAzureOrg'),
    userAzureProject: str('userAzureProject'),
    userAzurePat: str('userAzurePat'),
  };
}

/**
 * Normalizes user-entered settings before persisting to chrome.storage.local.
 */
export function normalizeSettingsForStorage(settings: ExtensionSettingsState): ExtensionSettingsState {
  return {
    userAiProvider: settings.userAiProvider,
    userOpenAiModel: settings.userOpenAiModel,
    userClaudeModel: settings.userClaudeModel,
    userCustomOpenAiModel: settings.userCustomOpenAiModel.trim(),
    userCustomClaudeModel: settings.userCustomClaudeModel.trim(),
    userOpenAiKey: settings.userOpenAiKey.trim(),
    userClaudeKey: settings.userClaudeKey.trim(),
    userJiraUrl: settings.userJiraUrl.trim(),
    userJiraEmail: settings.userJiraEmail.trim(),
    userJiraToken: settings.userJiraToken.trim(),
    userJiraProject: settings.userJiraProject.trim().toUpperCase(),
    userSlackWebhook: settings.userSlackWebhook.trim(),
    userSlackChannel: settings.userSlackChannel.trim(),
    userAzureOrg: settings.userAzureOrg.trim(),
    userAzureProject: settings.userAzureProject.trim(),
    userAzurePat: settings.userAzurePat.trim(),
  };
}

/**
 * Returns true if any setting differs from the last saved/loaded snapshot.
 */
export function hasUnsavedSettingsChanges(
  current: ExtensionSettingsState,
  saved: ExtensionSettingsState
): boolean {
  return EXTENSION_SETTING_KEYS.some((key) => current[key] !== saved[key]);
}
