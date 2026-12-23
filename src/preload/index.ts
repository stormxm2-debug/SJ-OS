import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  CodingExecEvent,
  CodingExecRequest,
  CodingExecResult
} from '@shared/providers'
import type { CompanyStartupSnapshot } from '@shared/startup'
import type {
  AiGatewayStatus,
  AiTranscribeRequest,
  AiTranscribeResult
} from '@shared/aiGateway'
import type {
  ClaudeExportRequest,
  ClaudeExportResult,
  ClaudeRunRequest,
  ClaudeRunResult
} from '@shared/claudeCode'
import type {
  AutoBuildJobUpdate,
  ClaudeAutoBuildJob,
  ClaudeBuildCompletionReport,
  ClaudeJobCommitState,
  ClaudeRunnerDiagnostics,
  ClaudeSmokeTestResult,
  CreateAutoBuildJobRequest,
  QueueState,
  SafeCheckKind,
  SafeCheckResult
} from '@shared/claudeAutoBuild'
import type { RemoteRunnerConfig, RemoteRunnerStatus } from '@shared/remoteTaskPoll'
import type { RemoteProjectStatus } from '@shared/remoteProjects'
import type {
  ParallelBuildJob,
  ParallelJobUpdate,
  ReviewDecision,
  WorktreeCommitResult,
  WorktreeMergeResult,
  WorktreeReview
} from '@shared/claudeParallel'
import type {
  ApplyDeployScriptResult,
  DeploymentRun,
  DeploymentRunUpdate,
  PackageScriptsInfo
} from '@shared/deployment'
import type {
  ElectronPackageRun,
  ElectronPackagingConfig,
  PackageReadiness,
  PackageRunUpdate
} from '@shared/electronPackage'
import type { ReleaseSnapshot, SnapshotMeta } from '@shared/releaseSnapshot'
import type {
  CreateJarvisTicketInput,
  DirectorDraft,
  JarvisTicket,
  UpdateJarvisTicketInput
} from '@shared/jarvisTickets'
import type {
  DependencyGraph,
  EngineState,
  InsurerProfile,
  LearnedElement
} from '@shared/securityLearning'
import type { PackageOutputInspection, RegisteredPackageInfo } from '@shared/distributionPackage'
import type {
  KbAutoRegisterStatus,
  KbConfigResult,
  KbCustomerPayload,
  KbExtractResult,
  KbFillOptions,
  KbFillResult,
  KbOpenPortalResult
} from '@shared/insurerAutoRegister/kbInsure'

/**
 * Secure bridge between the renderer (UI) and the main process (backend).
 *
 * The renderer never gets direct Node, network, or filesystem access — only
 * this typed, explicit surface. It exposes app metadata plus the `coding`
 * channel the Developer worker's provider uses to run real file generation in
 * the main process and receive streamed progress.
 */
const api = {
  app: {
    getInfo: (): Promise<{ name: string; version: string }> =>
      ipcRenderer.invoke('app:getInfo')
  },
  coding: {
    execute: (request: CodingExecRequest): Promise<CodingExecResult> =>
      ipcRenderer.invoke('coding:execute', request),
    onEvent: (callback: (event: CodingExecEvent) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: CodingExecEvent): void =>
        callback(payload)
      ipcRenderer.on('coding:event', handler)
      return () => {
        ipcRenderer.removeListener('coding:event', handler)
      }
    }
  },
  external: {
    /**
     * Open an APPROVED external link by key (e.g. 'youtube'). The main process
     * validates the key against its whitelist — raw URLs are never accepted.
     */
    open: (key: string): Promise<{ ok: boolean; key?: string; url?: string; error?: string }> =>
      ipcRenderer.invoke('external:open', key),
    /**
     * 특정 브라우저(크롬/엣지)로 https URL 열기 — 보험사 전산 전용 브라우저용.
     * main이 https 검증 후 브라우저 실행 파일을 직접 spawn한다(셸 미경유).
     * 미설치면 ok:false — 호출부가 기본 브라우저로 폴백할 것.
     */
    openInBrowser: (url: string, browser: 'chrome' | 'edge'): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('external:open-in-browser', url, browser)
  },
  ai: {
    /**
     * Electron Main AI Gateway status (Jarvis desktop mode). Returns only
     * sanitized readiness flags — never the OpenAI API key. This is the default
     * local AI transport: no separate proxy server, no localhost:8787.
     */
    getStatus: (): Promise<AiGatewayStatus> => ipcRenderer.invoke('sj-ai:status'),
    /**
     * Transcribe recorded audio via the main process (OpenAI). Audio bytes are
     * sent over IPC, transcribed in main, and only the transcript text comes
     * back. The API key never crosses this bridge in either direction.
     */
    transcribeAudio: (request: AiTranscribeRequest): Promise<AiTranscribeResult> =>
      ipcRenderer.invoke('sj-ai:transcribe', request)
  },
  claude: {
    /**
     * Export a Claude Code prompt to a safe .md file inside the project's
     * `.sj-os/claude-prompts/` folder. The main process controls the write path
     * (never renderer-supplied), refuses to write .env/secrets, and never runs
     * any shell command. Returns the written file path only.
     */
    exportPrompt: (request: ClaudeExportRequest): Promise<ClaudeExportResult> =>
      ipcRenderer.invoke('sj-claude:export-prompt', request),
    /**
     * Run an APPROVED Claude Code job. The main process validates approval,
     * workspace, prompt-file location, and dangerous commands. Actual execution
     * is currently disabled (returns a disabled result) — no shell command runs.
     */
    runApprovedJob: (request: ClaudeRunRequest): Promise<ClaudeRunResult> =>
      ipcRenderer.invoke('sj-claude:run-approved', request),
    /** Open the exported-prompts folder in the OS file explorer. */
    openPromptsFolder: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('sj-claude:open-prompts-folder')
  },
  tickets: {
    /**
     * 자비스 작업 티켓 (디렉터→개발자→리뷰어). 파일(.sj-os/tickets/) rw만 —
     * 경로는 main이 조립하고 taskId는 검증된다. 실행은 claudeBuild가 담당.
     */
    list: (): Promise<JarvisTicket[]> => ipcRenderer.invoke('sj-tickets:list'),
    create: (input: CreateJarvisTicketInput): Promise<JarvisTicket> =>
      ipcRenderer.invoke('sj-tickets:create', input),
    update: (taskId: string, patch: UpdateJarvisTicketInput): Promise<JarvisTicket | null> =>
      ipcRenderer.invoke('sj-tickets:update', taskId, patch),
    remove: (taskId: string): Promise<boolean> => ipcRenderer.invoke('sj-tickets:delete', taskId),
    /** 리뷰어 AI 실행 (읽기 전용 검증자) — 판정까지 수 분 걸릴 수 있음. */
    review: (taskId: string): Promise<{ ok: boolean; ticket: JarvisTicket | null; error?: string }> =>
      ipcRenderer.invoke('sj-tickets:review-run', taskId),
    /** 디렉터 AI 티켓 초안 설계 (읽기 전용) — 확정은 사람이 보드에서 저장할 때. */
    directorDraft: (command: string): Promise<{ ok: boolean; draft: DirectorDraft | null; error?: string }> =>
      ipcRenderer.invoke('sj-tickets:director-draft', command)
  },
  claudeBuild: {
    /**
     * Jarvis → Claude Code Auto Builder. The renderer sends a validated prompt +
     * job id only — never a shell command. The main process spawns Claude Code,
     * streams logs, and runs fixed verification commands.
     */
    createJob: (request: CreateAutoBuildJobRequest): Promise<ClaudeAutoBuildJob> =>
      ipcRenderer.invoke('sj-claude-build:create', request),
    runJob: (id: string): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:run', id),
    cancelJob: (id: string): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:cancel', id),
    getJob: (id: string): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:get', id),
    listJobs: (): Promise<ClaudeAutoBuildJob[]> => ipcRenderer.invoke('sj-claude-build:list'),
    /** Run fixed environment checks (node/npm/npx/claude) — main process only. */
    checkRunnerEnvironment: (): Promise<ClaudeRunnerDiagnostics> =>
      ipcRenderer.invoke('sj-claude-build:check-env'),
    /** Harmless smoke test (fixed prompt, no file changes). */
    smokeTest: (): Promise<ClaudeSmokeTestResult> => ipcRenderer.invoke('sj-claude-build:smoke-test'),
    /** Run a fixed, non-mutating safe check (enum only; never an arbitrary command). */
    safeCheck: (kind: SafeCheckKind): Promise<SafeCheckResult> => ipcRenderer.invoke('sj-claude-build:safe-check', kind),
    onJobUpdate: (callback: (update: AutoBuildJobUpdate) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: AutoBuildJobUpdate): void => callback(payload)
      ipcRenderer.on('sj-claude-build:job-update', handler)
      return () => ipcRenderer.removeListener('sj-claude-build:job-update', handler)
    },
    // --- queue (single writer; main serializes) ---
    getQueueState: (): Promise<QueueState> => ipcRenderer.invoke('sj-claude-build:queue-state'),
    setQueueAutoRun: (on: boolean): Promise<QueueState> =>
      ipcRenderer.invoke('sj-claude-build:queue-auto-run', on),
    pauseQueue: (): Promise<QueueState> => ipcRenderer.invoke('sj-claude-build:queue-pause'),
    resumeQueue: (): Promise<QueueState> => ipcRenderer.invoke('sj-claude-build:queue-resume'),
    runNextQueued: (): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:queue-next'),
    cancelQueuedJob: (id: string): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:queue-cancel', id),
    /** Approve a generated auto-repair job so it can be run (never auto-runs). */
    approveRepairJob: (id: string): Promise<ClaudeAutoBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-build:approve-repair', id),
    /** Read-only commit/push state (changed files + eligibility) for a job. */
    loadJobCommitState: (id: string): Promise<ClaudeJobCommitState> =>
      ipcRenderer.invoke('sj-claude-build:commit-state', id),
    /** Commit the job's changes (explicit; safe staging; no `git add .`). */
    commitApprovedJob: (id: string): Promise<ClaudeJobCommitState> =>
      ipcRenderer.invoke('sj-claude-build:commit', id),
    /** Push the committed job to origin/<currentBranch> (explicit; never force). */
    pushApprovedCommit: (id: string): Promise<ClaudeJobCommitState> =>
      ipcRenderer.invoke('sj-claude-build:push', id),
    /** Generate a human-readable completion report (read-only git inspection). */
    generateCompletionReport: (id: string): Promise<ClaudeBuildCompletionReport | null> =>
      ipcRenderer.invoke('sj-claude-build:completion-report', id),
    onQueueState: (callback: (state: QueueState) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: QueueState): void => callback(payload)
      ipcRenderer.on('sj-claude-build:queue-state', handler)
      return () => ipcRenderer.removeListener('sj-claude-build:queue-state', handler)
    }
  },
  claudeParallel: {
    /**
     * Worktree-based parallel builder (foundation). The renderer sends only a
     * source job id; the main process prepares an isolated git worktree/branch
     * and runs Claude Code inside it. No auto-merge, no shell from the renderer.
     */
    prepareWorktree: (sourceJobId: string): Promise<ParallelBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-parallel:prepare', sourceJobId),
    runWorktreeJob: (sourceJobId: string): Promise<ParallelBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-parallel:run', sourceJobId),
    getJob: (sourceJobId: string): Promise<ParallelBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-parallel:get', sourceJobId),
    listJobs: (): Promise<ParallelBuildJob[]> => ipcRenderer.invoke('sj-claude-parallel:list'),
    /** Read-only worktree change review (fixed git inspection; NO merge). */
    loadWorktreeReview: (sourceJobId: string): Promise<WorktreeReview> =>
      ipcRenderer.invoke('sj-claude-parallel:review', sourceJobId),
    markReviewDecision: (
      sourceJobId: string,
      decision: ReviewDecision,
      notes?: string
    ): Promise<ParallelBuildJob | null> =>
      ipcRenderer.invoke('sj-claude-parallel:review-decision', { sourceJobId, decision, notes }),
    /** Commit a worktree's changes on its branch (explicit; safe staging; no push). */
    commitWorktreeJob: (sourceJobId: string): Promise<WorktreeCommitResult> =>
      ipcRenderer.invoke('sj-claude-parallel:commit', sourceJobId),
    /** Merge an APPROVED worktree into main (explicit; validated; no push). */
    mergeApprovedWorktree: (sourceJobId: string): Promise<WorktreeMergeResult> =>
      ipcRenderer.invoke('sj-claude-parallel:merge', sourceJobId),
    onJobUpdate: (callback: (update: ParallelJobUpdate) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: ParallelJobUpdate): void => callback(payload)
      ipcRenderer.on('sj-claude-parallel:job-update', handler)
      return () => ipcRenderer.removeListener('sj-claude-parallel:job-update', handler)
    }
  },
  deploy: {
    /**
     * Approved deployment runner. The renderer sends only a release item id; the
     * main process runs preflight + the fixed `npm run deploy` (if package.json
     * defines it). No arbitrary command, no shell, no auto-deploy.
     */
    scriptExists: (): Promise<boolean> => ipcRenderer.invoke('sj-deploy:script-exists'),
    preflight: (releaseItemId: string): Promise<DeploymentRun> =>
      ipcRenderer.invoke('sj-deploy:preflight', releaseItemId),
    runApproved: (releaseItemId: string): Promise<DeploymentRun> =>
      ipcRenderer.invoke('sj-deploy:run', releaseItemId),
    cancel: (releaseItemId: string): Promise<DeploymentRun | null> =>
      ipcRenderer.invoke('sj-deploy:cancel', releaseItemId),
    get: (releaseItemId: string): Promise<DeploymentRun | null> =>
      ipcRenderer.invoke('sj-deploy:get', releaseItemId),
    onRunUpdate: (callback: (update: DeploymentRunUpdate) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: DeploymentRunUpdate): void => callback(payload)
      ipcRenderer.on('sj-deploy:run-update', handler)
      return () => ipcRenderer.removeListener('sj-deploy:run-update', handler)
    },
    /** Read-only inspection of package.json deploy/build/typecheck scripts. */
    inspectPackageScripts: (): Promise<PackageScriptsInfo> =>
      ipcRenderer.invoke('sj-deploy:inspect-scripts'),
    /** Apply a validated deploy script to package.json (approved write; never runs it). */
    applyDeployScript: (script: string): Promise<ApplyDeployScriptResult> =>
      ipcRenderer.invoke('sj-deploy:apply-script', script)
  },
  electronPackage: {
    /**
     * Electron installer package center. The renderer sends only a run id; main
     * inspects package.json and runs an EXISTING package script (dist/package/
     * make/electron:build) after approval + preflight. No publish, no upload, no
     * dependency install, no shell from the renderer.
     */
    inspectReadiness: (): Promise<PackageReadiness> => ipcRenderer.invoke('sj-package:inspect'),
    preflight: (id: string): Promise<ElectronPackageRun> => ipcRenderer.invoke('sj-package:preflight', id),
    runApproved: (id: string): Promise<ElectronPackageRun> => ipcRenderer.invoke('sj-package:run', id),
    cancel: (id: string): Promise<ElectronPackageRun | null> => ipcRenderer.invoke('sj-package:cancel', id),
    get: (id: string): Promise<ElectronPackageRun | null> => ipcRenderer.invoke('sj-package:get', id),
    onRunUpdate: (callback: (update: PackageRunUpdate) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: PackageRunUpdate): void => callback(payload)
      ipcRenderer.on('sj-package:run-update', handler)
      return () => ipcRenderer.removeListener('sj-package:run-update', handler)
    },
    /** Read-only packaging-config inspection (tool detection + proposals). */
    inspectConfig: (): Promise<ElectronPackagingConfig> => ipcRenderer.invoke('sj-package-config:inspect'),
    /** Apply the approved packaging config to package.json (validated; missing keys only). */
    applyConfig: (): Promise<ElectronPackagingConfig> => ipcRenderer.invoke('sj-package-config:apply')
  },
  releaseSnapshot: {
    /**
     * Release snapshot / Git tag center. The renderer sends only a snapshot id
     * (+ optional display metadata); the tag name is derived in main from
     * package.json version. Main runs fixed git tag/push only — never `npm
     * version`, `--tags`, `--force`, or a build. Tag create + push are two
     * explicit steps.
     */
    inspectTagReadiness: (meta?: SnapshotMeta): Promise<ReleaseSnapshot> =>
      ipcRenderer.invoke('sj-snapshot:inspect', meta),
    createApprovedTag: (snapshotId: string): Promise<ReleaseSnapshot> =>
      ipcRenderer.invoke('sj-snapshot:create-tag', snapshotId),
    pushApprovedTag: (snapshotId: string): Promise<ReleaseSnapshot> =>
      ipcRenderer.invoke('sj-snapshot:push-tag', snapshotId)
  },
  distributionPackage: {
    /**
     * Staff distribution package registry. The renderer sends only a detected id;
     * main inspects fixed output folders and computes SHA-256 for a detected file.
     * No upload, no publish, no build, no arbitrary path, no shell.
     */
    inspectPackageOutputs: (): Promise<PackageOutputInspection> => ipcRenderer.invoke('sj-dist:inspect'),
    registerPackage: (detectedId: string): Promise<RegisteredPackageInfo> =>
      ipcRenderer.invoke('sj-dist:register', detectedId)
  },
  kbAutoRegister: {
    /**
     * KB손해보험 고객등록 로컬 자동 입력 — Electron 메인 전용 브리지.
     * · KB 포털 창은 메모리 세션(디스크 쿠키 없음)으로 열리고, 로그인은 설계사가 직접 한다.
     * · fill 로 넘긴 고객 값(주민번호 포함)은 메모리에서만 쓰이며 응답에는 값이 없다(키·라벨만).
     * · 최종 저장/등록/제출 버튼은 절대 자동 클릭하지 않는다.
     */
    status: (): Promise<KbAutoRegisterStatus> => ipcRenderer.invoke('kb-auto-register:status'),
    openPortal: (): Promise<KbOpenPortalResult> => ipcRenderer.invoke('kb-auto-register:open-portal'),
    closePortal: (): Promise<KbOpenPortalResult> => ipcRenderer.invoke('kb-auto-register:close-portal'),
    fill: (payload: KbCustomerPayload, options?: KbFillOptions): Promise<KbFillResult> =>
      ipcRenderer.invoke('kb-auto-register:fill', payload, options ?? {}),
    extract: (): Promise<KbExtractResult> => ipcRenderer.invoke('kb-auto-register:extract'),
    getConfig: (): Promise<KbConfigResult> => ipcRenderer.invoke('kb-auto-register:get-config'),
    saveConfig: (jsonText: string): Promise<KbConfigResult> =>
      ipcRenderer.invoke('kb-auto-register:save-config', jsonText),
    onStateChange: (callback: (state: KbAutoRegisterStatus) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: KbAutoRegisterStatus): void => callback(payload)
      ipcRenderer.on('kb-auto-register:state', handler)
      return () => ipcRenderer.removeListener('kb-auto-register:state', handler)
    }
  },
  securityLearning: {
    /**
     * 자동 보안 모듈 탐지 및 학습 엔진 (관찰·학습 전용). 렌더러는 읽기 전용 상태와
     * 학습 결과만 받는다. 종료/제어 채널은 노출하지 않는다 — 메인은 어떤 프로세스도 종료하지 않는다.
     */
    getState: (): Promise<EngineState> => ipcRenderer.invoke('sj-seclearn:status'),
    listInsurers: (): Promise<InsurerProfile[]> => ipcRenderer.invoke('sj-seclearn:list-insurers'),
    listLearned: (insurerId?: string): Promise<LearnedElement[]> =>
      ipcRenderer.invoke('sj-seclearn:learned', insurerId),
    getGraph: (insurerId: string): Promise<DependencyGraph> =>
      ipcRenderer.invoke('sj-seclearn:graph', insurerId),
    beginSession: (insurerId: string, insurerName?: string): Promise<EngineState> =>
      ipcRenderer.invoke('sj-seclearn:begin-session', { insurerId, insurerName }),
    captureAfter: (): Promise<EngineState> => ipcRenderer.invoke('sj-seclearn:capture-after'),
    endSession: (): Promise<EngineState> => ipcRenderer.invoke('sj-seclearn:end-session'),
    /** 완전 자동 감지 켜기/끄기 (사용자 조작 없이 전산 실행을 자동 학습). */
    setAutoWatch: (enabled: boolean): Promise<EngineState> =>
      ipcRenderer.invoke('sj-seclearn:set-auto-watch', enabled),
    onStateChange: (callback: (state: EngineState) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: EngineState): void => callback(payload)
      ipcRenderer.on('sj-seclearn:state', handler)
      return () => {
        ipcRenderer.removeListener('sj-seclearn:state', handler)
      }
    }
  },
  companyStartup: {
    start: (): Promise<CompanyStartupSnapshot> =>
      ipcRenderer.invoke('company:start'),
    onStateChange: (callback: (snapshot: CompanyStartupSnapshot) => void): (() => void) => {
      const handler = (_event: IpcRendererEvent, payload: CompanyStartupSnapshot): void =>
        callback(payload)
      ipcRenderer.on('company:startup:state', handler)
      return () => {
        ipcRenderer.removeListener('company:startup:state', handler)
      }
    }
  },
  // 원격 작업 수신 러너(이슈 #76) — 설정/상태/시작/정지. 자격정보는 다루지 않음(PC gh/git 재사용).
  remoteTask: {
    getConfig: (): Promise<RemoteRunnerConfig> => ipcRenderer.invoke('remote-task:get-config'),
    setConfig: (patch: Partial<RemoteRunnerConfig>): Promise<RemoteRunnerConfig> =>
      ipcRenderer.invoke('remote-task:set-config', patch),
    status: (): Promise<RemoteRunnerStatus> => ipcRenderer.invoke('remote-task:status'),
    start: (): Promise<RemoteRunnerStatus> => ipcRenderer.invoke('remote-task:start'),
    stop: (): Promise<RemoteRunnerStatus> => ipcRenderer.invoke('remote-task:stop')
  },
  // 다중 저장소 원격 작업(허용 목록 프로젝트만) — 작업 폴더/runnerId/주기 설정, 연결 검사, 명시적 시작/정지.
  remoteProjects: {
    list: (): Promise<RemoteProjectStatus[]> => ipcRenderer.invoke('remote-project:list'),
    setConfig: (id: string, patch: { workspace?: string; runnerId?: string; pollSeconds?: number }): Promise<RemoteProjectStatus | null> =>
      ipcRenderer.invoke('remote-project:set-config', id, patch),
    verify: (id: string): Promise<RemoteProjectStatus> => ipcRenderer.invoke('remote-project:verify', id),
    start: (id: string): Promise<RemoteProjectStatus> => ipcRenderer.invoke('remote-project:start', id),
    stop: (id: string): Promise<RemoteProjectStatus> => ipcRenderer.invoke('remote-project:stop', id)
  }
}

// Context isolation is always enabled (see main process webPreferences),
// so the bridge is the only channel exposed to the renderer.
contextBridge.exposeInMainWorld('sj', api)

export type SjApi = typeof api
