import { useState } from 'react';
import type {
  PermissionMode,
  ProjectPolicyRecord,
  ProjectRecord,
  ProviderHealthCheckResult,
  SettingsSnapshot,
} from '../../shared/ipc-schema.ts';
import { DEFAULT_MODELS_BY_PROVIDER } from '../../shared/provider-validation.ts';
import { formatProviderDisplay, getProviderModelValue } from '../utils/formatters.ts';

interface SettingsScreenProps {
  readonly settings: SettingsSnapshot;
  readonly projects: readonly ProjectRecord[];
  readonly executorProviderInput: string;
  readonly openaiBaseUrlInput: string;
  readonly openaiModelInput: string;
  readonly anthropicBaseUrlInput: string;
  readonly anthropicModelInput: string;
  readonly providerConfigMsg: string | null;
  readonly providerConfigError: string | null;
  readonly secretProviderId: string;
  readonly secretInput: string;
  readonly secretStatusMsg: string | null;
  readonly policyProjectId: string;
  readonly projectPolicy: ProjectPolicyRecord | null;
  readonly allowRulesInput: string;
  readonly askRulesInput: string;
  readonly denyRulesInput: string;
  readonly onSetSettings: (s: SettingsSnapshot) => void;
  readonly onSetExecutorProviderInput: (val: string) => void;
  readonly onSetOpenaiBaseUrlInput: (val: string) => void;
  readonly onSetOpenaiModelInput: (val: string) => void;
  readonly onSetAnthropicBaseUrlInput: (val: string) => void;
  readonly onSetAnthropicModelInput: (val: string) => void;
  readonly onSetProviderConfigError: (val: string | null) => void;
  readonly onSaveProviderSettings: () => Promise<void>;
  readonly onSetSecretProviderId: (val: string) => void;
  readonly onSetSecretInput: (val: string) => void;
  readonly onSaveSecret: () => Promise<void>;
  readonly onUpdateGlobalMode: (mode: PermissionMode) => Promise<void>;
  readonly onSetPolicyProjectId: (val: string) => void;
  readonly onSetAllowRulesInput: (val: string) => void;
  readonly onSetAskRulesInput: (val: string) => void;
  readonly onSetDenyRulesInput: (val: string) => void;
  readonly onSaveProjectPolicy: (mode: PermissionMode) => Promise<void>;
  readonly onError: (msg: string) => void;
}

export function SettingsScreen({
  settings,
  projects,
  executorProviderInput,
  openaiBaseUrlInput,
  openaiModelInput,
  anthropicBaseUrlInput,
  anthropicModelInput,
  providerConfigMsg,
  providerConfigError,
  secretProviderId,
  secretInput,
  secretStatusMsg,
  policyProjectId,
  projectPolicy,
  allowRulesInput,
  askRulesInput,
  denyRulesInput,
  onSetSettings,
  onSetExecutorProviderInput,
  onSetOpenaiBaseUrlInput,
  onSetOpenaiModelInput,
  onSetAnthropicBaseUrlInput,
  onSetAnthropicModelInput,
  onSetProviderConfigError,
  onSaveProviderSettings,
  onSetSecretProviderId,
  onSetSecretInput,
  onSaveSecret,
  onUpdateGlobalMode,
  onSetPolicyProjectId,
  onSetAllowRulesInput,
  onSetAskRulesInput,
  onSetDenyRulesInput,
  onSaveProjectPolicy,
  onError,
}: SettingsScreenProps) {
  const [healthTestProviderId, setHealthTestProviderId] = useState('openai-compatible');
  const [healthTestResult, setHealthTestResult] = useState<ProviderHealthCheckResult | null>(null);

  const activeChatModel =
    getProviderModelValue(settings.activeProviderId, openaiModelInput, anthropicModelInput) ||
    settings.activeModelId ||
    DEFAULT_MODELS_BY_PROVIDER[settings.activeProviderId] ||
    '(Chưa nhập model)';

  const activeExecutorModel = executorProviderInput
    ? getProviderModelValue(executorProviderInput, openaiModelInput, anthropicModelInput) || '(Chưa nhập model)'
    : '(Chưa cấu hình)';

  return (
    <div
      data-testid="settings-panel"
      style={{
        padding: '16px',
        background: '#111827',
        border: '1px solid #334155',
        borderRadius: '8px',
        color: '#e2e8f0',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
        <div style={{ padding: '12px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '14px', fontWeight: 600 }}>Model để chat</div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <label style={{ fontSize: '12px', minWidth: '70px' }}>Provider:</label>
            <select
              data-testid="settings-provider-select"
              value={settings.activeProviderId}
              onChange={async (e) => {
                const nextProvider = e.target.value;
                onSetProviderConfigError(null);
                const nextModel =
                  getProviderModelValue(nextProvider, openaiModelInput, anthropicModelInput) ||
                  DEFAULT_MODELS_BY_PROVIDER[nextProvider] ||
                  '';
                const res = await window.governance.updateGlobalSettings({
                  activeProviderId: nextProvider,
                  activeModelId: nextModel,
                });
                if (res.ok) onSetSettings(res);
                else onSetProviderConfigError(`${res.code}: ${res.message}`);
              }}
              style={{ flex: 1, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '5px', borderRadius: '4px' }}
            >
              <option value="antigravity-cli">Antigravity CLI (chỉ lập kế hoạch)</option>
              <option value="openai-compatible">OpenAI-compatible / Ollama</option>
              <option value="anthropic">Anthropic Claude</option>
            </select>
          </div>
          <div data-testid="settings-chat-active-model" style={{ fontSize: '12px', color: '#94a3b8' }}>
            Model đang dùng: <strong style={{ color: '#e2e8f0' }}>{activeChatModel}</strong>
          </div>
        </div>

        <div style={{ padding: '12px', background: '#0b1220', border: '1px solid #1e293b', borderRadius: '6px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '14px', fontWeight: 600 }}>Model thực thi</div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <label style={{ fontSize: '12px', minWidth: '70px' }}>Provider:</label>
            <select
              data-testid="settings-executor-select"
              value={executorProviderInput}
              onChange={(e) => {
                onSetProviderConfigError(null);
                onSetExecutorProviderInput(e.target.value);
              }}
              style={{ flex: 1, background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '5px', borderRadius: '4px' }}
            >
              <option value="">(Chưa cấu hình — chặn thực thi)</option>
              <option value="openai-compatible">OpenAI-compatible / Ollama</option>
              <option value="anthropic">Anthropic Claude</option>
            </select>
          </div>
          <div data-testid="settings-executor-active-model" style={{ fontSize: '12px', color: '#94a3b8' }}>
            Model đang dùng: <strong style={{ color: '#e2e8f0' }}>{activeExecutorModel}</strong>
          </div>
        </div>
      </div>

      <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ fontSize: '14px', fontWeight: 600 }}>Cấu hình từng Provider (mỗi provider nhập model 1 nơi)</div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '12px', minWidth: '175px' }}>OpenAI-compatible Base URL:</label>
          <input
            data-testid="settings-openai-baseurl-input"
            value={openaiBaseUrlInput}
            onChange={(e) => onSetOpenaiBaseUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:11434"
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
          />
          <label style={{ fontSize: '12px' }}>Model:</label>
          <input
            data-testid="settings-openai-model-input"
            value={openaiModelInput}
            onChange={(e) => onSetOpenaiModelInput(e.target.value)}
            placeholder="ví dụ: qwen2.5-coder:7b"
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '190px', borderRadius: '4px' }}
          />
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '12px', minWidth: '175px' }}>Anthropic Base URL:</label>
          <input
            data-testid="settings-anthropic-baseurl-input"
            value={anthropicBaseUrlInput}
            onChange={(e) => onSetAnthropicBaseUrlInput(e.target.value)}
            placeholder="https://api.anthropic.com"
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
          />
          <label style={{ fontSize: '12px' }}>Model:</label>
          <input
            data-testid="settings-anthropic-model-input"
            value={anthropicModelInput}
            onChange={(e) => onSetAnthropicModelInput(e.target.value)}
            placeholder="ví dụ: claude-sonnet-4-20250514"
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '190px', borderRadius: '4px' }}
          />
        </div>
        <div style={{ fontSize: '12px', color: '#94a3b8' }}>
          {formatProviderDisplay('antigravity-cli')}: cố định model <code>agy-plan-only</code>.
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="save-provider-config-btn"
            onClick={() => void onSaveProviderSettings()}
            style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '6px 12px', cursor: 'pointer', fontSize: '12px' }}
          >
            Lưu cấu hình Model
          </button>
          {providerConfigMsg ? (
            <span data-testid="provider-config-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
              {providerConfigMsg}
            </span>
          ) : null}
          {providerConfigError ? (
            <span data-testid="provider-config-error" style={{ fontSize: '12px', color: '#f87171' }}>
              {providerConfigError}
            </span>
          ) : null}
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
          <label style={{ fontSize: '12px' }}>Kiểm tra kết nối:</label>
          <select
            data-testid="test-provider-select"
            value={healthTestProviderId}
            onChange={(e) => setHealthTestProviderId(e.target.value)}
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
          >
            <option value="openai-compatible">OpenAI-compatible / Ollama</option>
            <option value="anthropic">Anthropic Claude</option>
            <option value="antigravity-cli">Antigravity CLI</option>
          </select>
          <button
            type="button"
            data-testid="test-provider-health-btn"
            onClick={async () => {
              const res = await window.governance.providerCheckHealth({ providerId: healthTestProviderId });
              if (res.ok) {
                setHealthTestResult(res);
              } else {
                onError(`${res.code}: ${res.message}`);
              }
            }}
            style={{ background: '#0f766e', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
          >
            Kiểm tra kết nối
          </button>
          {healthTestResult ? (
            <span
              data-testid="provider-health-result"
              style={{
                fontSize: '12px',
                color: healthTestResult.status === 'READY' ? '#4ade80' : '#fbbf24',
              }}
            >
              [{healthTestResult.status}] {healthTestResult.message}
            </span>
          ) : null}
        </div>
      </div>

      <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px' }}>
        <div style={{ fontSize: '13px', fontWeight: 600, marginBottom: '6px' }}>
          API Key bảo mật (chỉ ghi một chiều qua DPAPI)
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            data-testid="secret-provider-select"
            value={secretProviderId}
            onChange={(e) => onSetSecretProviderId(e.target.value)}
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
          >
            <option value="openai-compatible">OpenAI-compatible / Ollama</option>
            <option value="anthropic">Anthropic Claude</option>
          </select>
          <input
            type="password"
            data-testid="secret-apikey-input"
            placeholder="Nhập API key (không đọc lại được)"
            value={secretInput}
            onChange={(e) => onSetSecretInput(e.target.value)}
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px 8px', width: '240px', borderRadius: '4px' }}
          />
          <button
            type="button"
            data-testid="save-secret-btn"
            onClick={() => void onSaveSecret()}
            style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 10px', cursor: 'pointer', fontSize: '12px' }}
          >
            Lưu API Key
          </button>
          {secretStatusMsg ? (
            <span data-testid="secret-status-msg" style={{ fontSize: '12px', color: '#4ade80' }}>
              {secretStatusMsg}
            </span>
          ) : null}
        </div>
      </div>

      <div style={{ borderTop: '1px solid #1e293b', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '13px', fontWeight: 600 }}>Chế độ quyền mặc định toàn cục:</label>
          <select
            data-testid="global-permission-select"
            value={settings.globalDefaultPermissionMode}
            onChange={(e) => void onUpdateGlobalMode(e.target.value as PermissionMode)}
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
          >
            <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
            <option value="AUTO">Tự động (AUTO)</option>
            <option value="TURBO">Nhanh (TURBO)</option>
          </select>
        </div>

        <div style={{ fontSize: '13px', fontWeight: 600 }}>Luật quyền riêng theo dự án (mỗi luật một dòng)</div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            data-testid="policy-project-select"
            value={policyProjectId}
            onChange={(e) => onSetPolicyProjectId(e.target.value)}
            style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
          >
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.name}
              </option>
            ))}
          </select>
          {projectPolicy ? (
            <>
              <select
                data-testid="project-policy-mode-select"
                value={projectPolicy.permissionMode}
                onChange={(e) => void onSaveProjectPolicy(e.target.value as PermissionMode)}
                style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '4px', borderRadius: '4px' }}
              >
                <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                <option value="AUTO">Tự động (AUTO)</option>
                <option value="TURBO">Nhanh (TURBO)</option>
              </select>
              <button
                type="button"
                data-testid="save-project-policy-btn"
                onClick={() => void onSaveProjectPolicy(projectPolicy.permissionMode)}
                style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '5px 12px', cursor: 'pointer', fontSize: '12px' }}
              >
                Lưu luật dự án
              </button>
            </>
          ) : null}
        </div>
        {projectPolicy ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: '#4ade80' }}>Cho phép (Allow)</label>
              <textarea
                data-testid="project-allow-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={allowRulesInput}
                onChange={(e) => onSetAllowRulesInput(e.target.value)}
                style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: '#fbbf24' }}>Hỏi (Ask)</label>
              <textarea
                data-testid="project-ask-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={askRulesInput}
                onChange={(e) => onSetAskRulesInput(e.target.value)}
                style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: '#f87171' }}>Cấm (Deny)</label>
              <textarea
                data-testid="project-deny-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={denyRulesInput}
                onChange={(e) => onSetDenyRulesInput(e.target.value)}
                style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', padding: '6px', borderRadius: '4px', fontSize: '12px' }}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
