import type {
  ChatMessageRecord,
  EvidenceSummaryItem,
  OrchestratorRunSummary,
  SessionRecord,
} from '../../shared/ipc-schema.ts';

export type NavTab = 'workspace' | 'projects' | 'work' | 'connections' | 'usage' | 'settings';
export type RightPanelTab = 'agent' | 'files' | 'terminal' | 'logs';
export type ThemeMode = 'light' | 'dark';

export const NAV_TITLES: Record<NavTab, string> = {
  workspace: 'Làm việc',
  projects: 'Dự án',
  work: 'Công việc',
  connections: 'Kết nối',
  usage: 'Sử dụng',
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

export function formatEvidenceSentenceVi(ev: EvidenceSummaryItem): string {
  const roleVi =
    ev.producedByRole === 'OWNER'
      ? 'Chủ sở hữu'
      : ev.producedByRole === 'ORCHESTRATOR'
        ? 'Trình điều phối'
        : ev.producedByRole === 'EXECUTOR'
          ? 'Trình thực thi'
          : ev.producedByRole;
  const pathVi = ev.executionPath === 'CORE_LOCAL' ? 'trên máy cục bộ' : 'qua kênh kết nối ngoài';
  return `${roleVi} đã thực hiện một tác vụ ${pathVi} và ghi nhận bằng chứng.`;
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
