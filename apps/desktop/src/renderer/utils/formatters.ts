import type {
  ChatMessageRecord,
  EvidenceSummaryItem,
  OrchestratorRunSummary,
  SessionRecord,
} from '../../shared/ipc-schema.ts';

export type NavTab = 'workspace' | 'projects' | 'work' | 'connections' | 'usage' | 'extensions' | 'settings';
export type SettingsSection = 'models' | 'projects' | 'connections' | 'extensions' | 'usage' | 'work';
export type RightPanelTab = 'agent' | 'files' | 'terminal' | 'logs';
export type ThemeMode = 'light' | 'dark';

export const SETTINGS_SECTION_TITLES: Record<SettingsSection, string> = {
  models: 'Model & Quyền',
  projects: 'Dự án',
  connections: 'Kết nối',
  extensions: 'Mở rộng',
  usage: 'Sử dụng',
  work: 'Lịch sử công việc',
};

export const NAV_TITLES: Record<NavTab, string> = {
  workspace: 'Làm việc',
  projects: 'Dự án',
  work: 'Công việc',
  connections: 'Kết nối',
  usage: 'Sử dụng',
  extensions: 'Mở rộng',
  settings: 'Cài đặt',
};

export function formatLocalTime(isoUtc: string): string {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return isoUtc;
  return date.toLocaleString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatPermissionSourceVi(source: SessionRecord['permissionModeSource']): string {
  if (source === 'EXPLICIT_OVERRIDE') return 'Riêng phiên';
  return 'Mặc định';
}

export function formatMessageStatusVi(status: ChatMessageRecord['status']): string | null {
  if (status === 'STREAMING') return 'Đang trả lời...';
  if (status === 'CANCELLED') return 'Đã dừng';
  if (status === 'ERROR') return 'Lỗi';
  return null;
}

export function formatRunStatusVi(status: OrchestratorRunSummary['status']): string {
  switch (status) {
    case 'RUNNING':
      return 'Đang chạy';
    case 'COMPLETED_PENDING_OWNER_MERGE':
      return 'Hoàn thành — chờ duyệt gộp nhánh';
    case 'WAITING_OWNER_APPROVAL':
      return 'Đang chờ bạn duyệt';
    case 'BLOCKED':
      return 'Bị chặn';
    case 'PARTIAL':
      return 'Hoàn thành một phần';
    case 'CANCELLED':
      return 'Đã huỷ';
    case 'FAILED':
      return 'Thất bại';
  }
}

export interface EvidenceDetailsVi {
  readonly sentence: string;
  readonly files: readonly string[];
}

export function extractEvidenceDetailsVi(ev: EvidenceSummaryItem): EvidenceDetailsVi {
  const roleVi =
    ev.producedByRole === 'OWNER'
      ? 'Chủ sở hữu'
      : ev.producedByRole === 'ORCHESTRATOR'
        ? 'Trình điều phối'
        : ev.producedByRole === 'EXECUTOR'
          ? 'Trình thực thi'
          : ev.producedByRole;
  const pathVi = ev.executionPath === 'CORE_LOCAL' ? 'trên máy cục bộ' : 'qua kênh kết nối ngoài';
  const payload = ev.payload ?? {};

  const filesSet = new Set<string>();
  const addFile = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) filesSet.add(val.trim());
  };
  addFile(payload.relativePath);
  addFile(payload.filePath);
  addFile(payload.path);
  if (Array.isArray(payload.filesChanged)) {
    for (const f of payload.filesChanged) addFile(f);
  }
  if (Array.isArray(payload.files)) {
    for (const f of payload.files) {
      if (typeof f === 'string') addFile(f);
      else if (f && typeof f === 'object') {
        addFile((f as { path?: unknown; relativePath?: unknown }).path);
        addFile((f as { path?: unknown; relativePath?: unknown }).relativePath);
      }
    }
  }
  const files = Array.from(filesSet);

  const actionRaw =
    (typeof payload.goal === 'string' && payload.goal.trim()) ||
    (typeof payload.summary === 'string' && payload.summary.trim()) ||
    (typeof payload.action === 'string' && payload.action.trim()) ||
    (typeof payload.tool === 'string' && payload.tool.trim()) ||
    (typeof payload.kind === 'string' && payload.kind.trim()) ||
    (typeof payload.requestType === 'string' && payload.requestType.trim()) ||
    '';

  const branchName = typeof payload.branchName === 'string' ? payload.branchName.trim() : '';
  const targetBranch = typeof payload.targetBranch === 'string' ? payload.targetBranch.trim() : '';
  const commandText =
    typeof payload.executable === 'string'
      ? [payload.executable, ...(Array.isArray(payload.args) ? payload.args.map(String) : [])].join(' ')
      : typeof payload.command === 'string'
        ? payload.command.trim()
        : '';

  const filesSuffix =
    files.length > 0
      ? ` (${files.length} file: ${files.slice(0, 4).join(', ')}${files.length > 4 ? ', ...' : ''})`
      : '';

  if (branchName && targetBranch) {
    return {
      sentence: `${roleVi} đã gộp nhánh ${branchName} vào ${targetBranch}${filesSuffix}.`,
      files,
    };
  }
  if (commandText) {
    return {
      sentence: `${roleVi} đã chạy lệnh "${commandText}" ${pathVi}${filesSuffix}.`,
      files,
    };
  }
  if (actionRaw) {
    return {
      sentence: `${roleVi} đã thực hiện "${actionRaw}" ${pathVi}${filesSuffix}.`,
      files,
    };
  }
  return {
    sentence: `${roleVi} đã thực hiện một tác vụ ${pathVi}${filesSuffix} và ghi nhận bằng chứng.`,
    files,
  };
}

export function formatEvidenceSentenceVi(ev: EvidenceSummaryItem): string {
  return extractEvidenceDetailsVi(ev).sentence;
}

export function formatProviderDisplay(providerId: string): string {
  if (providerId === 'antigravity-cli') return 'Antigravity CLI (chỉ lập kế hoạch)';
  if (providerId === 'openai-compatible') return 'OpenAI-compatible / Ollama';
  if (providerId === 'gemini') return 'Google Gemini';
  if (providerId === 'anthropic') return 'Anthropic Claude';
  if (providerId === 'mcp-client') return 'MCP Client ngoài (chỉ tư vấn / chat)';
  return providerId || 'Chưa cấu hình';
}

export function getProviderModelValue(
  providerId: string,
  openaiModel: string,
  anthropicModel: string,
  mcpToolName = '',
  geminiModel = '',
): string {
  if (providerId === 'antigravity-cli') return 'agy-plan-only';
  if (providerId === 'openai-compatible') return openaiModel.trim();
  if (providerId === 'gemini') return geminiModel.trim() || 'gemini-2.5-flash';
  if (providerId === 'anthropic') return anthropicModel.trim();
  if (providerId === 'mcp-client') return mcpToolName.trim() || 'ask';
  return '';
}
