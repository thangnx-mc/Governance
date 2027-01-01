import { useState } from 'react';
import type {
  PermissionMode,
  ProjectPolicyRecord,
  ProjectRecord,
  ProviderHealthCheckResult,
  SettingsSnapshot,
} from '../../shared/ipc-schema.ts';
import {
  DEFAULT_MODELS_BY_PROVIDER,
  GEMINI_OPENAI_COMPATIBLE_BASE_URL,
} from '../../shared/provider-validation.ts';
import { formatProviderDisplay, getProviderModelValue } from '../utils/formatters.ts';

interface SettingsScreenProps {
  readonly settings: SettingsSnapshot;
  readonly projects: readonly ProjectRecord[];
  readonly executorProviderInput: string;
  readonly openaiBaseUrlInput: string;
  readonly openaiModelInput: string;
  readonly geminiBaseUrlInput: string;
  readonly geminiModelInput: string;
  readonly anthropicBaseUrlInput: string;
  readonly anthropicModelInput: string;
  readonly mcpBaseUrlInput: string;
  readonly mcpToolInput: string;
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
  readonly onSetGeminiBaseUrlInput: (val: string) => void;
  readonly onSetGeminiModelInput: (val: string) => void;
  readonly onSetAnthropicBaseUrlInput: (val: string) => void;
  readonly onSetAnthropicModelInput: (val: string) => void;
  readonly onSetMcpBaseUrlInput: (val: string) => void;
  readonly onSetMcpToolInput: (val: string) => void;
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
  geminiBaseUrlInput,
  geminiModelInput,
  anthropicBaseUrlInput,
  anthropicModelInput,
  mcpBaseUrlInput,
  mcpToolInput,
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
  onSetGeminiBaseUrlInput,
  onSetGeminiModelInput,
  onSetAnthropicBaseUrlInput,
  onSetAnthropicModelInput,
  onSetMcpBaseUrlInput,
  onSetMcpToolInput,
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
  const [geminiModels, setGeminiModels] = useState<readonly string[]>([]);
  const [openaiModels, setOpenaiModels] = useState<readonly string[]>([]);
  const [modelsListStatus, setModelsListStatus] = useState<string | null>(null);

  const activeChatModel =
    getProviderModelValue(settings.activeProviderId, openaiModelInput, anthropicModelInput, mcpToolInput, geminiModelInput) ||
    settings.activeModelId ||
    DEFAULT_MODELS_BY_PROVIDER[settings.activeProviderId] ||
    '(Chưa nhập model)';

  const activeExecutorModel = executorProviderInput
    ? getProviderModelValue(executorProviderInput, openaiModelInput, anthropicModelInput, mcpToolInput, geminiModelInput) || '(Chưa nhập model)'
    : '(Chưa cấu hình)';

  return (
    <div data-testid="settings-panel" className="screen-container">
      <div className="screen-card">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
          <div className="screen-subcard">
            <div style={{ fontSize: '14px', fontWeight: 600 }}>Model để chat</div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <label style={{ fontSize: '12px', minWidth: '64px' }}>Provider:</label>
              <select
                data-testid="settings-provider-select"
                className="field-select"
                style={{ flex: 1 }}
                value={settings.activeProviderId}
                onChange={async (e) => {
                  const nextProvider = e.target.value;
                  onSetProviderConfigError(null);
                  const nextModel =
                    getProviderModelValue(nextProvider, openaiModelInput, anthropicModelInput, mcpToolInput, geminiModelInput) ||
                    DEFAULT_MODELS_BY_PROVIDER[nextProvider] ||
                    '';
                  const res = await window.governance.updateGlobalSettings({
                    activeProviderId: nextProvider,
                    activeModelId: nextModel,
                  });
                  if (res.ok) onSetSettings(res);
                  else onSetProviderConfigError(`${res.code}: ${res.message}`);
                }}
              >
                <option value="antigravity-cli">Antigravity CLI (chỉ lập kế hoạch)</option>
                <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                <option value="gemini">Google Gemini</option>
                <option value="anthropic">Anthropic Claude</option>
                <option value="mcp-client">MCP Client ngoài (chỉ tư vấn / chat)</option>
              </select>
            </div>
            <div data-testid="settings-chat-active-model" className="screen-muted">
              Model đang dùng: <strong style={{ color: 'var(--text-primary)' }}>{activeChatModel}</strong>
            </div>
          </div>

          <div className="screen-subcard">
            <div style={{ fontSize: '14px', fontWeight: 600 }}>Model thực thi</div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <label style={{ fontSize: '12px', minWidth: '64px' }}>Provider:</label>
              <select
                data-testid="settings-executor-select"
                className="field-select"
                style={{ flex: 1 }}
                value={executorProviderInput}
                onChange={(e) => {
                  onSetProviderConfigError(null);
                  onSetExecutorProviderInput(e.target.value);
                }}
              >
                <option value="">(Chưa cấu hình — chặn thực thi)</option>
                <option value="openai-compatible">OpenAI-compatible / Ollama</option>
                <option value="gemini">Google Gemini</option>
                <option value="anthropic">Anthropic Claude</option>
              </select>
            </div>
            <div data-testid="settings-executor-active-model" className="screen-muted">
              Model đang dùng: <strong style={{ color: 'var(--text-primary)' }}>{activeExecutorModel}</strong>
            </div>
          </div>
        </div>

        <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '14px', fontWeight: 600 }}>Cấu hình từng Provider (mỗi provider nhập model 1 nơi)</div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', minWidth: '175px' }}>OpenAI-compatible Base URL:</label>
            <input
              data-testid="settings-openai-baseurl-input"
              value={openaiBaseUrlInput}
              onChange={(e) => onSetOpenaiBaseUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:11434"
              className="field-input"
              style={{ width: '240px' }}
            />
            <label style={{ fontSize: '12px' }}>Model:</label>
            <input
              data-testid="settings-openai-model-input"
              value={openaiModelInput}
              onChange={(e) => onSetOpenaiModelInput(e.target.value)}
              placeholder="ví dụ: qwen2.5-coder:3b"
              className="field-input"
              style={{ width: '190px' }}
              list="openai-models-datalist"
            />
            <datalist id="openai-models-datalist">
              {openaiModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <button
              type="button"
              data-testid="fetch-openai-models-btn"
              className="btn-secondary"
              style={{ height: '30px', fontSize: '12px' }}
              onClick={async () => {
                setModelsListStatus(null);
                const res = await window.governance.providerListModels({ providerId: 'openai-compatible' });
                if (res.ok) {
                  setOpenaiModels(res.models);
                  if (res.models.length > 0 && !openaiModelInput.trim()) {
                    onSetOpenaiModelInput(res.models[0]!);
                  }
                  setModelsListStatus(`Đã tải ${res.models.length} model từ OpenAI-compatible.`);
                } else {
                  setModelsListStatus(`${res.code}: ${res.message}`);
                }
              }}
            >
              Tải model
            </button>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', minWidth: '175px' }}>Google Gemini Base URL:</label>
            <input
              data-testid="settings-gemini-baseurl-input"
              value={geminiBaseUrlInput}
              onChange={(e) => onSetGeminiBaseUrlInput(e.target.value)}
              placeholder={GEMINI_OPENAI_COMPATIBLE_BASE_URL}
              className="field-input"
              style={{ width: '240px' }}
            />
            <label style={{ fontSize: '12px' }}>Model:</label>
            <input
              data-testid="settings-gemini-model-input"
              value={geminiModelInput}
              onChange={(e) => onSetGeminiModelInput(e.target.value)}
              placeholder="gemini-2.5-flash"
              className="field-input"
              style={{ width: '170px' }}
            />
            {geminiModels.length > 0 ? (
              <select
                data-testid="settings-gemini-model-select"
                className="field-select"
                value={geminiModelInput}
                onChange={(e) => onSetGeminiModelInput(e.target.value)}
              >
                {geminiModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              data-testid="fetch-gemini-models-btn"
              className="btn-secondary"
              style={{ height: '30px', fontSize: '12px' }}
              onClick={async () => {
                setModelsListStatus(null);
                const res = await window.governance.providerListModels({ providerId: 'gemini' });
                if (res.ok) {
                  setGeminiModels(res.models);
                  if (res.models.length > 0 && !res.models.includes(geminiModelInput.trim())) {
                    onSetGeminiModelInput(res.models[0]!);
                  }
                  setModelsListStatus(`Đã tải ${res.models.length} model Google Gemini.`);
                } else {
                  setModelsListStatus(`${res.code}: ${res.message}`);
                }
              }}
            >
              Tải danh sách model
            </button>
            <button
              type="button"
              data-testid="preset-google-gemini-btn"
              className="btn-secondary"
              style={{ height: '30px', fontSize: '12px' }}
              onClick={() => {
                onSetGeminiBaseUrlInput(GEMINI_OPENAI_COMPATIBLE_BASE_URL);
                if (!geminiModelInput.trim()) {
                  onSetGeminiModelInput('gemini-2.5-flash');
                }
              }}
            >
              Preset Gemini
            </button>
          </div>
          {modelsListStatus ? (
            <div data-testid="models-list-status" className="screen-muted" style={{ fontSize: '12px' }}>
              {modelsListStatus}
            </div>
          ) : null}

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', minWidth: '175px' }}>Anthropic Base URL:</label>
            <input
              data-testid="settings-anthropic-baseurl-input"
              value={anthropicBaseUrlInput}
              onChange={(e) => onSetAnthropicBaseUrlInput(e.target.value)}
              placeholder="https://api.anthropic.com"
              className="field-input"
              style={{ width: '240px' }}
            />
            <label style={{ fontSize: '12px' }}>Model:</label>
            <input
              data-testid="settings-anthropic-model-input"
              value={anthropicModelInput}
              onChange={(e) => onSetAnthropicModelInput(e.target.value)}
              placeholder="ví dụ: claude-sonnet-4-20250514"
              className="field-input"
              style={{ width: '190px' }}
            />
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: '12px', minWidth: '175px' }}>MCP Client Endpoint URL:</label>
            <input
              data-testid="settings-mcp-baseurl-input"
              value={mcpBaseUrlInput}
              onChange={(e) => onSetMcpBaseUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:4100/mcp"
              className="field-input"
              style={{ width: '240px' }}
            />
            <label style={{ fontSize: '12px' }}>Tool:</label>
            <input
              data-testid="settings-mcp-tool-input"
              value={mcpToolInput}
              onChange={(e) => onSetMcpToolInput(e.target.value)}
              placeholder="ask"
              className="field-input"
              style={{ width: '190px' }}
            />
          </div>

          <div className="screen-muted">
            {formatProviderDisplay('antigravity-cli')}: cố định model <code className="md-inline-code">agy-plan-only</code>.
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="save-provider-config-btn"
              className="btn-primary"
              onClick={() => void onSaveProviderSettings()}
            >
              Lưu cấu hình Model
            </button>
            {providerConfigMsg ? (
              <span data-testid="provider-config-msg" style={{ fontSize: '12px', color: 'var(--success)' }}>
                {providerConfigMsg}
              </span>
            ) : null}
            {providerConfigError ? (
              <span data-testid="provider-config-error" style={{ fontSize: '12px', color: 'var(--danger)' }}>
                {providerConfigError}
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
            <label style={{ fontSize: '12px' }}>Kiểm tra kết nối:</label>
            <select
              data-testid="test-provider-select"
              className="field-select"
              value={healthTestProviderId}
              onChange={(e) => setHealthTestProviderId(e.target.value)}
            >
              <option value="openai-compatible">OpenAI-compatible / Ollama</option>
              <option value="gemini">Google Gemini</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="antigravity-cli">Antigravity CLI</option>
              <option value="mcp-client">MCP Client ngoài</option>
            </select>
            <button
              type="button"
              data-testid="test-provider-health-btn"
              className="btn-secondary"
              onClick={async () => {
                const res = await window.governance.providerCheckHealth({ providerId: healthTestProviderId });
                if (res.ok) {
                  setHealthTestResult(res);
                } else {
                  onError(`${res.code}: ${res.message}`);
                }
              }}
            >
              Kiểm tra kết nối
            </button>
            {healthTestResult ? (
              <span
                data-testid="provider-health-result"
                style={{
                  fontSize: '12px',
                  color: healthTestResult.status === 'READY' ? 'var(--success)' : 'var(--warn)',
                }}
              >
                [{healthTestResult.status}] {healthTestResult.message}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className="screen-card">
        <div style={{ fontSize: '14px', fontWeight: 600 }}>
          API Key bảo mật (chỉ ghi một chiều qua DPAPI)
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            data-testid="secret-provider-select"
            className="field-select"
            value={secretProviderId}
            onChange={(e) => onSetSecretProviderId(e.target.value)}
          >
            <option value="openai-compatible">OpenAI-compatible / Ollama</option>
            <option value="gemini">Google Gemini</option>
            <option value="anthropic">Anthropic Claude</option>
          </select>
          <input
            type="password"
            data-testid="secret-apikey-input"
            placeholder="Nhập API key (không đọc lại được)"
            value={secretInput}
            onChange={(e) => onSetSecretInput(e.target.value)}
            className="field-input"
            style={{ width: '250px' }}
          />
          <button
            type="button"
            data-testid="save-secret-btn"
            className="btn-primary"
            onClick={() => void onSaveSecret()}
          >
            Lưu API Key
          </button>
          {secretStatusMsg ? (
            <span data-testid="secret-status-msg" style={{ fontSize: '12px', color: 'var(--success)' }}>
              {secretStatusMsg}
            </span>
          ) : null}
        </div>
      </div>

      <div className="screen-card">
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: '13px', fontWeight: 600 }}>Chế độ quyền mặc định toàn cục:</label>
          <select
            data-testid="global-permission-select"
            className="field-select"
            value={settings.globalDefaultPermissionMode}
            onChange={(e) => void onUpdateGlobalMode(e.target.value as PermissionMode)}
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
            className="field-select"
            value={policyProjectId}
            onChange={(e) => onSetPolicyProjectId(e.target.value)}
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
                className="field-select"
                value={projectPolicy.permissionMode}
                onChange={(e) => void onSaveProjectPolicy(e.target.value as PermissionMode)}
              >
                <option value="REVIEW">Hỏi duyệt (REVIEW)</option>
                <option value="AUTO">Tự động (AUTO)</option>
                <option value="TURBO">Nhanh (TURBO)</option>
              </select>
              <button
                type="button"
                data-testid="save-project-policy-btn"
                className="btn-primary"
                onClick={() => void onSaveProjectPolicy(projectPolicy.permissionMode)}
              >
                Lưu luật dự án
              </button>
            </>
          ) : null}
        </div>
        {projectPolicy ? (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: 'var(--success)' }}>Cho phép (Allow)</label>
              <textarea
                data-testid="project-allow-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={allowRulesInput}
                onChange={(e) => onSetAllowRulesInput(e.target.value)}
                className="field-textarea"
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: 'var(--warn)' }}>Hỏi (Ask)</label>
              <textarea
                data-testid="project-ask-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={askRulesInput}
                onChange={(e) => onSetAskRulesInput(e.target.value)}
                className="field-textarea"
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: 'var(--danger)' }}>Cấm (Deny)</label>
              <textarea
                data-testid="project-deny-rules-input"
                rows={3}
                placeholder="Mỗi luật một dòng"
                value={denyRulesInput}
                onChange={(e) => onSetDenyRulesInput(e.target.value)}
                className="field-textarea"
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
