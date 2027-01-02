export const DENY_BUTTON_LABEL = 'Từ chối' as const;

export function summarizeDiffForNativeDialog(
  diffText: string,
  filePaths: readonly string[],
  maxChars = 1400,
): string {
  const trimmed = diffText.trim();
  if (!trimmed) return '(không có diff)';
  if (trimmed.length <= maxChars) return trimmed;
  const lines = trimmed.split(/\r?\n/);
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  const filesLine = filePaths.length > 0 ? filePaths.join(', ') : '(không rõ danh sách file)';
  const head = trimmed.slice(0, maxChars);
  return (
    `[Tóm tắt diff dài: ${lines.length} dòng, +${added}/-${removed}, ${trimmed.length} ký tự | File: ${filesLine}]\n` +
    `${head}\n... (Diff dài — xem đầy đủ trong ứng dụng Governance)`
  );
}

export interface NativeApprovalDialogOptions {
  readonly type: 'warning';
  readonly buttons: readonly [string, typeof DENY_BUTTON_LABEL];
  readonly defaultId: 1;
  readonly cancelId: 1;
  readonly noLink: true;
  readonly title: string;
  readonly message: string;
  readonly detail: string;
}

function buildApprovalDialogOptions(input: {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly approveLabel: string;
}): NativeApprovalDialogOptions {
  const label = input.approveLabel.trim();
  if (!label || label.toLowerCase() === 'confirm' || label.toLowerCase() === 'ok') {
    throw new Error(`INVALID_APPROVAL_BUTTON_LABEL: ${input.approveLabel}`);
  }
  return {
    type: 'warning',
    buttons: [label, DENY_BUTTON_LABEL],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: input.title,
    message: input.message,
    detail: input.detail,
  };
}

export function buildBrokerApprovalDialogOptions(input: {
  readonly requestType: 'WORK_REQUEST' | 'APP_CODE_CHANGE';
  readonly projectId: string;
  readonly projectName: string;
  readonly filePaths: readonly string[];
  readonly diffPreview: string;
  readonly expiresAtMs: number | null;
}): NativeApprovalDialogOptions {
  const count = input.filePaths.length;
  const isCodeChange = input.requestType === 'APP_CODE_CHANGE';
  const approveLabel = isCodeChange
    ? count > 0
      ? `Ghi ${count} file`
      : 'Ghi file'
    : 'Chạy yêu cầu công việc';

  const fileListText =
    count > 0 ? input.filePaths.join(', ') : '(không có danh sách file)';
  const deadlineLine =
    input.expiresAtMs !== null
      ? `\n\nHạn chờ duyệt: ${new Date(input.expiresAtMs).toLocaleTimeString('vi-VN')}`
      : '';

  return buildApprovalDialogOptions({
    title: `[AI bên ngoài (MCP)] ${isCodeChange ? `Ghi ${count} file` : 'Chạy công việc'} — Project: ${input.projectName}`,
    message:
      `CẢNH BÁO: Yêu cầu này đến từ AI bên ngoài qua MCP.\n` +
      `Project: ${input.projectName} (${input.projectId})\n` +
      (isCodeChange
        ? `Số file thay đổi: ${count} (${fileListText})`
        : `Loại yêu cầu: WORK_REQUEST`),
    detail:
      `Nguồn: AI bên ngoài (MCP)\n` +
      `Project: ${input.projectName} (${input.projectId})\n` +
      `Danh sách file: ${fileListText}\n\n` +
      `${summarizeDiffForNativeDialog(input.diffPreview, input.filePaths)}${deadlineLine}`,
    approveLabel,
  });
}

export function buildGatewayActionDialogOptions(input: {
  readonly kind: 'WRITE_FILE' | 'RUN_COMMAND';
  readonly projectId?: string;
  readonly summary: string;
  readonly actionHash: string;
  readonly detail: string;
}): NativeApprovalDialogOptions {
  const isWrite = input.kind === 'WRITE_FILE';
  const projectLabel = input.projectId ?? '(unknown)';
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] ${isWrite ? 'Ghi 1 file' : 'Chạy lệnh'} — Project: ${projectLabel}`,
    message: `${isWrite ? 'Ghi 1 file' : 'Chạy lệnh'} trong project ${projectLabel}: ${input.summary}?`,
    detail:
      `Nguồn: Trong ứng dụng (Execution Gateway)\n` +
      `Project: ${projectLabel}\n` +
      `Đối tượng: ${input.summary}\n` +
      `Action Hash: ${input.actionHash}\n\n` +
      `${summarizeDiffForNativeDialog(input.detail, [input.summary])}`,
    approveLabel: isWrite ? 'Ghi 1 file' : 'Chạy lệnh',
  });
}

export function buildWorktreeMergeDialogOptions(input: {
  readonly projectId?: string;
  readonly branchName: string;
  readonly targetBranch: string;
  readonly filesChanged: readonly string[];
  readonly diffText: string;
}): NativeApprovalDialogOptions {
  const count = input.filesChanged.length;
  const approveLabel = count > 0 ? `Merge ${count} file` : 'Merge nhánh';
  const projectLabel = input.projectId ?? input.branchName;
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Merge ${count} file vào ${input.targetBranch} — ${projectLabel}`,
    message: `Merge nhánh ${input.branchName} vào ${input.targetBranch}?`,
    detail:
      `Nguồn: Trong ứng dụng (Worktree Merge)\n` +
      `Nhánh: ${input.branchName} -> ${input.targetBranch}\n` +
      `Danh sách file: ${input.filesChanged.join(', ') || '(none)'}\n\n` +
      `Diff:\n${summarizeDiffForNativeDialog(input.diffText, input.filesChanged)}`,
    approveLabel,
  });
}

export function buildGlobalPermissionLoosenDialogOptions(input: {
  readonly currentMode: string;
  readonly requestedMode: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: '[Trong ứng dụng] Nới quyền mặc định toàn cục',
    message: `Nới quyền Global Default từ ${input.currentMode} lên ${input.requestedMode}?`,
    detail: `Nguồn: Trong ứng dụng (Settings)\nHiện tại: ${input.currentMode}\nYêu cầu: ${input.requestedMode}`,
    approveLabel: 'Nới quyền mặc định',
  });
}

export function buildProjectPolicyLoosenDialogOptions(input: {
  readonly projectId: string;
  readonly prevMode: string;
  readonly nextMode: string;
  readonly prevAllow: readonly string[];
  readonly nextAllow: readonly string[];
  readonly prevAsk: readonly string[];
  readonly nextAsk: readonly string[];
  readonly prevDeny: readonly string[];
  readonly nextDeny: readonly string[];
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Nới quyền bảo mật — Project: ${input.projectId}`,
    message: `Nới chính sách bảo mật cho project ${input.projectId}?`,
    detail: [
      `Nguồn: Trong ứng dụng (Project Policy)`,
      `Project: ${input.projectId}`,
      `Mode: ${input.prevMode} -> ${input.nextMode}`,
      `Allow rules: ${JSON.stringify(input.prevAllow)} -> ${JSON.stringify(input.nextAllow)}`,
      `Ask rules: ${JSON.stringify(input.prevAsk)} -> ${JSON.stringify(input.nextAsk)}`,
      `Deny rules: ${JSON.stringify(input.prevDeny)} -> ${JSON.stringify(input.nextDeny)}`,
    ].join('\n'),
    approveLabel: 'Nới quyền project',
  });
}

export function buildSessionPermissionLoosenDialogOptions(input: {
  readonly sessionId: string;
  readonly currentMode: string;
  readonly requestedMode: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Nới quyền phiên chat (${input.sessionId})`,
    message: `Nới quyền phiên ${input.sessionId} từ ${input.currentMode} lên ${input.requestedMode}?`,
    detail: `Nguồn: Trong ứng dụng (Session)\nSession: ${input.sessionId}\nHiện tại: ${input.currentMode}\nYêu cầu: ${input.requestedMode}`,
    approveLabel: 'Nới quyền phiên',
  });
}

export function buildSessionPermissionResetDialogOptions(input: {
  readonly sessionId: string;
  readonly currentMode: string;
  readonly globalDefaultMode: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Đặt lại quyền phiên chat (${input.sessionId})`,
    message: `Đặt lại quyền phiên ${input.sessionId} từ ${input.currentMode} về Global Default (${input.globalDefaultMode})?`,
    detail: `Nguồn: Trong ứng dụng (Session)\nSession: ${input.sessionId}\nHiện tại: ${input.currentMode}\nGlobal Default: ${input.globalDefaultMode}`,
    approveLabel: 'Đặt lại quyền phiên',
  });
}

export function buildCliAgentTurnDialogOptions(input: {
  readonly displayName: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Chạy 1 lượt CLI Agent (${input.displayName}) — KHÔNG phải sandbox`,
    message: `Cho phép CLI agent (${input.displayName}) chạy 1 lượt lập kế hoạch/tư vấn?`,
    detail:
      'Nguồn: Trong ứng dụng (CLI Adapter)\n' +
      'WARNING: Git worktree and --sandbox are NOT a security sandbox. CLI agent runs with --mode plan --sandbox --disable-slash-commands in isolated app dataDir and is restricted to planning/advisory only (never Executor).',
    approveLabel: 'Chạy 1 lượt CLI',
  });
}

export function buildKillSwitchResetDialogOptions(): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: '[Trong ứng dụng] Tắt Dừng khẩn cấp (Reset Kill Switch)',
    message: 'Mở lại Execution Gateway sau Dừng khẩn cấp?',
    detail: 'Nguồn: Trong ứng dụng (Kill Switch)\nThao tác này cho phép các hành động được chính sách cho phép chạy lại.',
    approveLabel: 'Mở lại hệ thống',
  });
}

export function buildTerminalCreateDialogOptions(input: {
  readonly projectId: string;
  readonly cwdRelative?: string;
  readonly cols: number;
  readonly rows: number;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Mở Terminal tương tác — Project: ${input.projectId}`,
    message: `Mở Terminal ConPTY (cmd.exe) cho project ${input.projectId}?`,
    detail: `Nguồn: Trong ứng dụng (Terminal)\nProject: ${input.projectId}\nCwd: ${input.cwdRelative || '<project root>'}\nKích thước: ${input.cols}x${input.rows}`,
    approveLabel: 'Mở Terminal',
  });
}

export function buildProjectMcpApprovalDialogOptions(input: {
  readonly projectId: string;
  readonly approved: boolean;
  readonly allowedReadRoots?: readonly string[];
  readonly allowedDocRoots?: readonly string[];
}): NativeApprovalDialogOptions {
  const actionLabel = input.approved ? 'Cấp quyền MCP' : 'Thu hồi MCP';
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] ${actionLabel} — Project: ${input.projectId}`,
    message: `${actionLabel} cho project ${input.projectId}?`,
    detail: input.approved
      ? `Nguồn: Trong ứng dụng (Projects)\nProject: ${input.projectId}\nRead roots: ${(input.allowedReadRoots ?? ['README.md', 'docs', 'reports']).join(', ')}\nDoc roots: ${(input.allowedDocRoots ?? ['docs']).join(', ')}`
      : `Nguồn: Trong ứng dụng (Projects)\nProject: ${input.projectId}\nMCP server sẽ không còn quyền truy cập project này.`,
    approveLabel: actionLabel,
  });
}

export function buildCreatePairingCodeDialogOptions(): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: '[Trong ứng dụng] Tạo mã ghép nối MCP',
    message: 'Tạo mã ghép nối OAuth dùng một lần (hết hạn sau 5 phút)?',
    detail: 'Nguồn: Trong ứng dụng (Kết nối)\nChỉ cấp mã này cho client AI bên ngoài mà bạn tin cậy (ví dụ ChatGPT Web).',
    approveLabel: 'Tạo mã ghép nối',
  });
}

export function buildRevokeClientDialogOptions(input: {
  readonly clientId: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Thu hồi quyền Client MCP (${input.clientId})`,
    message: `Thu hồi token và ngắt quyền của client ${input.clientId}?`,
    detail: `Nguồn: Trong ứng dụng (Kết nối)\nClient ID: ${input.clientId}`,
    approveLabel: 'Thu hồi client',
  });
}

export function buildOpenExternalUrlDialogOptions(input: {
  readonly url: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: '[Liên kết ngoài] Xác nhận mở trình duyệt',
    message: 'Bạn có muốn mở liên kết ngoài này trong trình duyệt mặc định?',
    detail:
      `URL: ${input.url}\n\n` +
      'Hãy kiểm tra kỹ tên miền trước khi đồng ý. Ứng dụng không tự động mở liên kết ngoài nếu bạn chưa xác nhận.',
    approveLabel: 'Mở liên kết ngoài',
  });
}

export function buildProviderBaseUrlChangeDialogOptions(input: {
  readonly providerId: string;
  readonly previousBaseUrl: string;
  readonly nextBaseUrl: string;
  readonly nextHost: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Đổi máy chủ Provider (${input.providerId})`,
    message: `Xác nhận đổi máy chủ của ${input.providerId} sang ${input.nextHost}?`,
    detail:
      `Nguồn: Trong ứng dụng (Cài đặt Provider)\n` +
      `Provider: ${input.providerId}\n` +
      `Máy chủ cũ: ${input.previousBaseUrl || '(chưa cấu hình)'}\n` +
      `Máy chủ mới: ${input.nextBaseUrl} (host: ${input.nextHost})\n\n` +
      `Cảnh báo: API key (nếu có) và nội dung chat sẽ được gửi tới: ${input.nextBaseUrl}.\n` +
      'Key đã lưu cho máy chủ cũ sẽ bị vô hiệu hoá và bạn cần nhập lại key nếu máy chủ mới yêu cầu.',
    approveLabel: 'Đổi máy chủ',
  });
}

export function buildInstallSkillDialogOptions(input: {
  readonly name: string;
  readonly sourcePath: string;
  readonly hasScripts: boolean;
  readonly scriptFiles: readonly string[];
}): NativeApprovalDialogOptions {
  const scriptWarn = input.hasScripts
    ? `\n\nCẢNH BÁO: Thư mục này có chứa ${input.scriptFiles.length} script (${input.scriptFiles.slice(0, 5).join(', ')}). ` +
      'Ứng dụng KHÔNG BAO GIỜ tự động chạy các script này.'
    : '';
  return buildApprovalDialogOptions({
    title: `[Mở rộng] Cài đặt Skill "${input.name}"`,
    message: `Cài đặt Skill "${input.name}" từ thư mục cục bộ?`,
    detail:
      `Nguồn: Thư mục cục bộ\n` +
      `Đường dẫn: ${input.sourcePath}\n` +
      `Chỉ nạp hướng dẫn SKILL.md và tài liệu tham chiếu tĩnh.${scriptWarn}`,
    approveLabel: 'Cài đặt Skill',
  });
}

export function buildAddMcpServerDialogOptions(input: {
  readonly name: string;
  readonly transport: 'HTTP' | 'STDIO';
  readonly targetLabel: string;
}): NativeApprovalDialogOptions {
  const securityWarning =
    input.transport === 'STDIO'
      ? '\n\nCẢNH BÁO BẢO MẬT NGHIÊM TRỌNG:\n' +
        '- MCP stdio KHÔNG bị sandbox trên Windows.\n' +
        '- Tiến trình chạy dưới cùng tài khoản Windows của bạn nên CÓ THỂ tự giải mã các tệp secret DPAPI của Governance trên đĩa và đọc/ghi tệp của bạn.\n' +
        '- Mọi tool của server này luôn mặc định "Hỏi" ở mọi chế độ (kể cả AUTO và TURBO).'
      : '\n\nLưu ý: Mọi tool của MCP server ngoài luôn mặc định "Hỏi" ở mọi chế độ (kể cả AUTO và TURBO).';
  return buildApprovalDialogOptions({
    title: `[Mở rộng] Thêm MCP Server (${input.transport}) — ${input.name}`,
    message: `Xác nhận thêm MCP Server "${input.name}" (${input.transport})?`,
    detail:
      `Tên: ${input.name}\n` +
      `Giao thức: ${input.transport}\n` +
      `Đích: ${input.targetLabel}` +
      securityWarning,
    approveLabel: 'Thêm MCP Server',
  });
}

export function buildExternalMcpToolAllowDialogOptions(input: {
  readonly projectId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly untrustedDescription: string;
  readonly definitionHash: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Mở rộng] Cho phép tool MCP "${input.toolName}" cho dự án`,
    message: `Cho phép tool "${input.toolName}" (${input.serverName}) chạy không hỏi trong dự án ${input.projectId}?`,
    detail:
      `Dự án: ${input.projectId}\n` +
      `MCP Server: ${input.serverName}\n` +
      `Tool: ${input.toolName}\n` +
      `Hash định nghĩa: ${input.definitionHash}\n` +
      `Mô tả (dữ liệu không tin cậy): ${input.untrustedDescription || '(không có)'}\n\n` +
      'Quyền này chỉ áp dụng cho dự án trên và gắn với hash định nghĩa hiện tại. Nếu tool đổi tên, mô tả hoặc schema, quyền sẽ tự động quay về "Hỏi".',
    approveLabel: 'Cho phép tool này',
  });
}

export function buildExternalMcpToolCallDialogOptions(input: {
  readonly projectId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly untrustedDescription: string;
  readonly argsPreview: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Mở rộng] Chạy tool MCP "${input.toolName}"`,
    message: `Cho phép chạy tool "${input.toolName}" trên MCP Server "${input.serverName}"?`,
    detail:
      `Dự án: ${input.projectId}\n` +
      `MCP Server: ${input.serverName}\n` +
      `Tool: ${input.toolName}\n` +
      `Mô tả (dữ liệu không tin cậy): ${input.untrustedDescription || '(không có)'}\n\n` +
      `Tham số:\n${input.argsPreview}`,
    approveLabel: 'Chạy tool MCP',
  });
}

export function buildDeleteSessionDialogOptions(input: {
  readonly sessionId: string;
  readonly title: string;
}): NativeApprovalDialogOptions {
  return buildApprovalDialogOptions({
    title: `[Trong ứng dụng] Xoá hội thoại "${input.title}"`,
    message: `Bạn có chắc muốn xoá hội thoại "${input.title}"?`,
    detail:
      `Phiên chat: ${input.title} (${input.sessionId})\n\n` +
      'Lưu ý: Chỉ xoá lịch sử tin nhắn của hội thoại này. Nhật ký kiểm toán (audit) và bằng chứng (evidence) vẫn được giữ nguyên.',
    approveLabel: 'Xoá hội thoại',
  });
}
