import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrokerApprovalDialogOptions,
  buildCliAgentTurnDialogOptions,
  buildCreatePairingCodeDialogOptions,
  buildGatewayActionDialogOptions,
  buildGlobalPermissionLoosenDialogOptions,
  buildKillSwitchResetDialogOptions,
  buildProjectMcpApprovalDialogOptions,
  buildProjectPolicyLoosenDialogOptions,
  buildRevokeClientDialogOptions,
  buildSessionPermissionLoosenDialogOptions,
  buildSessionPermissionResetDialogOptions,
  buildTerminalCreateDialogOptions,
  buildWorktreeMergeDialogOptions,
  DENY_BUTTON_LABEL,
  type NativeApprovalDialogOptions,
} from '../src/shared/approval-dialogs.ts';

function assertSafeDenyDefaults(opts: NativeApprovalDialogOptions, expectedSourceTag: string, expectedApproveLabel: string) {
  assert.equal(opts.type, 'warning');
  assert.equal(opts.buttons.length, 2);
  assert.equal(opts.buttons[0], expectedApproveLabel);
  assert.equal(opts.buttons[1], DENY_BUTTON_LABEL);
  assert.notEqual(opts.buttons[0].toLowerCase(), 'confirm');
  assert.notEqual(opts.buttons[0].toLowerCase(), 'ok');
  // Default button (Enter) and Esc (cancelId) MUST both map to "Từ chối" (index 1)
  assert.equal(opts.defaultId, 1);
  assert.equal(opts.cancelId, 1);
  assert.equal(opts.buttons[opts.defaultId], DENY_BUTTON_LABEL);
  assert.equal(opts.buttons[opts.cancelId], DENY_BUTTON_LABEL);
  assert.equal(opts.noLink, true);
  assert.ok(opts.title.includes(expectedSourceTag), `Expected title "${opts.title}" to include "${expectedSourceTag}"`);
}

test('All 13 native approval dialogs default to Từ chối (Enter & Esc), forbid generic Confirm, and state request source/project/diff', () => {
  // 1. External MCP APP_CODE_CHANGE (1 file)
  const mcpWrite1 = buildBrokerApprovalDialogOptions({
    requestType: 'APP_CODE_CHANGE',
    projectId: 'proj_alpha',
    projectName: 'Alpha Repo',
    filePaths: ['src/app.ts'],
    diffPreview: '--- src/app.ts\n+++ src/app.ts\n+ const x = 1;',
    expiresAtMs: Date.now() + 300_000,
  });
  assertSafeDenyDefaults(mcpWrite1, '[AI bên ngoài (MCP)]', 'Ghi 1 file');
  assert.ok(mcpWrite1.title.includes('Alpha Repo'));
  assert.ok(mcpWrite1.message.includes('CẢNH BÁO'));
  assert.ok(mcpWrite1.message.includes('AI bên ngoài'));
  assert.ok(mcpWrite1.detail.includes('src/app.ts'));
  assert.ok(mcpWrite1.detail.includes('+ const x = 1;'));

  // 1b. External MCP APP_CODE_CHANGE (3 files)
  const mcpWrite3 = buildBrokerApprovalDialogOptions({
    requestType: 'APP_CODE_CHANGE',
    projectId: 'proj_alpha',
    projectName: 'Alpha Repo',
    filePaths: ['a.ts', 'b.ts', 'c.ts'],
    diffPreview: '+ changes',
    expiresAtMs: null,
  });
  assertSafeDenyDefaults(mcpWrite3, '[AI bên ngoài (MCP)]', 'Ghi 3 file');
  assert.ok(mcpWrite3.detail.includes('a.ts, b.ts, c.ts'));

  // 1c. External MCP WORK_REQUEST
  const mcpWork = buildBrokerApprovalDialogOptions({
    requestType: 'WORK_REQUEST',
    projectId: 'proj_alpha',
    projectName: 'Alpha Repo',
    filePaths: [],
    diffPreview: 'Title: Add feature\nDescription: details',
    expiresAtMs: null,
  });
  assertSafeDenyDefaults(mcpWork, '[AI bên ngoài (MCP)]', 'Chạy yêu cầu công việc');
  assert.ok(mcpWork.message.includes('CẢNH BÁO'));

  // 2. Execution Gateway WRITE_FILE & RUN_COMMAND
  const gwWrite = buildGatewayActionDialogOptions({
    kind: 'WRITE_FILE',
    projectId: 'proj_alpha',
    summary: 'README.md',
    actionHash: 'a'.repeat(64),
    detail: '+ hello',
  });
  assertSafeDenyDefaults(gwWrite, '[Trong ứng dụng]', 'Ghi 1 file');
  assert.ok(gwWrite.title.includes('proj_alpha'));
  assert.ok(gwWrite.detail.includes('README.md'));
  assert.ok(gwWrite.detail.includes('+ hello'));

  const gwCmd = buildGatewayActionDialogOptions({
    kind: 'RUN_COMMAND',
    projectId: 'proj_alpha',
    summary: 'npm test',
    actionHash: 'b'.repeat(64),
    detail: 'Command: npm.cmd test',
  });
  assertSafeDenyDefaults(gwCmd, '[Trong ứng dụng]', 'Chạy lệnh');

  // 3. Worktree Merge
  const merge = buildWorktreeMergeDialogOptions({
    projectId: 'proj_alpha',
    branchName: 'gov/exec/task-1',
    targetBranch: 'main',
    filesChanged: ['src/a.ts', 'src/b.ts'],
    diffText: '+ line',
  });
  assertSafeDenyDefaults(merge, '[Trong ứng dụng]', 'Merge 2 file');
  assert.ok(merge.title.includes('proj_alpha'));
  assert.ok(merge.detail.includes('src/a.ts, src/b.ts'));
  assert.ok(merge.detail.includes('+ line'));

  // 4. Global permission loosen
  assertSafeDenyDefaults(
    buildGlobalPermissionLoosenDialogOptions({ currentMode: 'AUTO', requestedMode: 'TURBO' }),
    '[Trong ứng dụng]',
    'Nới quyền mặc định',
  );

  // 5. Project policy loosen
  assertSafeDenyDefaults(
    buildProjectPolicyLoosenDialogOptions({
      projectId: 'proj_alpha',
      prevMode: 'REVIEW',
      nextMode: 'AUTO',
      prevAllow: [],
      nextAllow: ['git status'],
      prevAsk: [],
      nextAsk: [],
      prevDeny: ['rm'],
      nextDeny: ['rm'],
    }),
    '[Trong ứng dụng]',
    'Nới quyền project',
  );

  // 6. Session permission loosen
  assertSafeDenyDefaults(
    buildSessionPermissionLoosenDialogOptions({ sessionId: 'sess_1', currentMode: 'AUTO', requestedMode: 'TURBO' }),
    '[Trong ứng dụng]',
    'Nới quyền phiên',
  );

  // 7. Session permission reset
  assertSafeDenyDefaults(
    buildSessionPermissionResetDialogOptions({ sessionId: 'sess_1', currentMode: 'REVIEW', globalDefaultMode: 'AUTO' }),
    '[Trong ứng dụng]',
    'Đặt lại quyền phiên',
  );

  // 8. CLI Agent Turn
  const cli = buildCliAgentTurnDialogOptions({ displayName: 'Antigravity CLI' });
  assertSafeDenyDefaults(cli, '[Trong ứng dụng]', 'Chạy 1 lượt CLI');
  assert.match(cli.detail, /NOT a security sandbox/i);

  // 9. Kill Switch Reset
  assertSafeDenyDefaults(buildKillSwitchResetDialogOptions(), '[Trong ứng dụng]', 'Mở lại hệ thống');

  // 10. Terminal Create
  assertSafeDenyDefaults(
    buildTerminalCreateDialogOptions({ projectId: 'proj_alpha', cols: 100, rows: 30 }),
    '[Trong ứng dụng]',
    'Mở Terminal',
  );

  // 11. Project MCP Approval & Revocation
  assertSafeDenyDefaults(
    buildProjectMcpApprovalDialogOptions({ projectId: 'proj_alpha', approved: true }),
    '[Trong ứng dụng]',
    'Cấp quyền MCP',
  );
  assertSafeDenyDefaults(
    buildProjectMcpApprovalDialogOptions({ projectId: 'proj_alpha', approved: false }),
    '[Trong ứng dụng]',
    'Thu hồi MCP',
  );

  // 12. Create Pairing Code
  assertSafeDenyDefaults(buildCreatePairingCodeDialogOptions(), '[Trong ứng dụng]', 'Tạo mã ghép nối');

  // 13. Revoke Client
  assertSafeDenyDefaults(
    buildRevokeClientDialogOptions({ clientId: 'gov_cli_123' }),
    '[Trong ứng dụng]',
    'Thu hồi client',
  );
});
