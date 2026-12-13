import { BRAND } from '@renderer/brand/brand'
import CommandParser from './CommandParser'
import IntentRouter from './IntentRouter'
import ToolExecutor from './ToolExecutor'
import ConversationHistory from './ConversationHistory'
import IntentClassifier from './IntentClassifier'
import AnswerService from './AnswerService'
import ImplementationIntake, { WORKSPACE_LABEL } from './ImplementationIntake'
import UniversalBuildIntake from './UniversalBuildIntake'
import ExternalActionService from './ExternalActionService'
import { jarvisGptBrainService } from './JarvisGptBrainService'
import type { GptMode } from './JarvisGptBrainService'
import { jarvisBrainService } from './JarvisBrainService'
import { buildJarvisContext } from './JarvisContextService'
import { developerPromptRepository } from '@renderer/services/developer-prompt/DeveloperPromptRepository'
import { generateImplementationPrompt } from '@renderer/services/developer-prompt/implementationPromptGenerator'
import { categoryFor, startSession, finalizeSession, failSession } from './commandSession'
import type { JarvisCommandSession } from './types'
import type {
  DeveloperPromptPriority,
  DeveloperPromptRiskLevel
} from '@renderer/services/developer-prompt/types'
import type {
  JarvisAnswerResult,
  JarvisClassification,
  JarvisExecutionResult,
  JarvisExternalResult,
  JarvisGptResult,
  JarvisImplementationResult,
  JarvisSource,
  JarvisState,
  JarvisUniversalBuildResult,
  ParsedCommand,
  ToolCall
} from './types'

/** Per-target navigation copy for the Jarvis Command Router. */
interface NavInfo {
  summary: string
  nextAction: string
  suggested: string[]
}

const NAV_INFO: Record<string, NavInfo> = {
  autopilot: {
    summary:
      '오토파일럿 화면으로 이동할 수 있습니다. 여기서 회사 시작 또는 한 단계 실행으로 AI 회사 운영 루프를 돌릴 수 있습니다.',
    nextAction: '오토파일럿에서 회사 시작 또는 한 단계 실행',
    suggested: ['오늘 브리핑', '회사 시작', '자비스가 오토파일럿 실행하게 해']
  },
  'fc-os': {
    summary: 'FC OS 화면으로 이동할 수 있습니다. FC 출근/활동/월 실적을 확인하고 관리할 수 있습니다.',
    nextAction: 'FC OS에서 오늘 출근 현황 확인',
    suggested: ['오늘 FC 출근 현황', '이번 달 실적', 'FC OS에 팀별 필터 추가해']
  },
  approvals: {
    summary: '승인센터 화면으로 이동할 수 있습니다. 대기 중인 승인 요청을 검토/승인/반려할 수 있습니다.',
    nextAction: '승인센터에서 대기 중 요청 검토',
    suggested: ['오늘 브리핑', '이번 달 실적']
  },
  qa: {
    summary: 'QA 센터 화면으로 이동할 수 있습니다. 품질 점검과 QA 준비 상태를 확인할 수 있습니다.',
    nextAction: 'QA 센터에서 QA 준비 상태 확인',
    suggested: ['오늘 브리핑', 'DevOps']
  },
  release: {
    summary: '릴리즈센터 화면으로 이동할 수 있습니다. 릴리스 준비 상태와 배포 파이프라인을 확인할 수 있습니다.',
    nextAction: '릴리즈센터에서 릴리스 준비 상태 확인',
    suggested: ['오늘 브리핑', 'DevOps']
  },
  devops: {
    summary: 'DevOps 센터 화면으로 이동할 수 있습니다. 운영/배포 상태를 확인할 수 있습니다.',
    nextAction: 'DevOps 센터에서 운영 상태 확인',
    suggested: ['오늘 브리핑', 'QA 센터']
  }
}

/**
 * JarvisService — the CEO-facing control layer for SJ OS. It classifies a
 * command into a mode and dispatches:
 *  - answer: read local workspace data via AnswerService
 *  - implementation-request: raise + route a request via ImplementationIntake
 *  - navigation: surface a navigation target
 *  - briefing: cross-workspace daily summary
 *  - unknown: fall back to the legacy parser/executor (mock help)
 *
 * No AI/API call, no git, no file edits — implementation commands become safe,
 * structured requests routed through PM / Approval / DevOS / Autopilot.
 */
export class JarvisService {
  private parser = new CommandParser()
  private router = new IntentRouter()
  private executor = new ToolExecutor()
  private history = new ConversationHistory()
  private classifier = new IntentClassifier()
  private answers = new AnswerService()
  private intake = new ImplementationIntake()
  private universalBuild = new UniversalBuildIntake()
  private externals = new ExternalActionService()
  private gpt = jarvisGptBrainService
  private brain = jarvisBrainService
  /** 패널이 동기화해 주는 현재 앱 모드 — 브레인 프롬프트·이동 화이트리스트에 사용. */
  private appMode: 'staff' | 'ceo' = 'staff'

  private state: JarvisState = {
    isOpen: false,
    input: '',
    status: 'idle',
    mode: 'unknown',
    response: '자비스가 대기 중입니다.',
    toolCalls: [],
    history: [],
    recentCommands: [],
    suggestedCommands: []
  }

  // Store contract — mirrors AutopilotService / useLiveCompany so React views
  // stay in sync with the singleton. Without this, mutating the singleton (e.g.
  // the Topbar "자비스" button calling open()) never re-renders the panel, and the
  // full-screen modal desyncs from the state the rest of the app mutates — the
  // overlay then traps clicks app-wide. Every state change must call emit().
  private listeners = new Set<() => void>()

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener())
  }

  open(): void {
    this.state.isOpen = true
    this.emit()
  }

  /** 현재 앱 모드(직원/대표) 동기화 — 패널이 mount/모드 변경 시 호출. */
  setAppMode(mode: 'staff' | 'ceo'): void {
    this.appMode = mode
  }

  /**
   * Open Jarvis and queue a command to prefill the input (e.g. from a dashboard
   * suggestion). Does NOT execute the command — the user reviews/edits it and
   * presses Enter / Send. The panel consumes the draft via consumePendingDraft().
   */
  openWithDraft(text: string): void {
    this.state.isOpen = true
    this.state.pendingDraft = text
    this.emit()
  }

  /** Clear the queued prefill draft once the panel has applied it. */
  consumePendingDraft(): void {
    if (this.state.pendingDraft != null) {
      this.state.pendingDraft = null
      this.emit()
    }
  }

  close(): void {
    this.state.isOpen = false
    this.emit()
  }

  toggle(): void {
    this.state.isOpen = !this.state.isOpen
    this.emit()
  }

  /**
   * Reset the current command/session state back to idle without touching the
   * open flag, conversation history, or any business data. Used by the Jarvis
   * "리셋" control to clear a stuck/finished command, its timeline and errors.
   */
  resetCommandState(): void {
    this.state.status = 'idle'
    this.state.mode = 'unknown'
    this.state.response = '자비스가 대기 중입니다.'
    this.state.toolCalls = []
    this.state.lastError = undefined
    this.state.answer = undefined
    this.state.implementation = undefined
    this.state.universalBuild = undefined
    this.state.external = undefined
    this.state.gpt = undefined
    this.state.source = undefined
    this.state.navigationTarget = null
    this.state.suggestedCommands = []
    this.state.session = undefined
    this.emit()
  }

  getState(): JarvisState {
    return {
      ...this.state,
      history: this.history.getEntries(),
      recentCommands: this.history.getRecentCommands()
    }
  }

  updateInput(input: string): void {
    this.state.input = input
    this.emit()
  }

  classify(raw: string): JarvisClassification {
    return this.classifier.classify(raw)
  }

  private tool(name: string, detail: string): ToolCall {
    return { id: `tool-${Date.now()}-${Math.round(Math.random() * 1e6)}`, name, status: 'done', detail }
  }

  async executeCommand(raw: string): Promise<JarvisExecutionResult> {
    const command = raw.trim()
    this.state.status = 'thinking'
    this.state.response = '명령을 해석하는 중입니다…'
    this.state.toolCalls = []
    this.state.lastError = undefined
    this.state.answer = undefined
    this.state.implementation = undefined
    this.state.universalBuild = undefined
    this.state.external = undefined
    this.state.gpt = undefined
    this.state.source = undefined
    this.state.navigationTarget = null
    this.state.suggestedCommands = []
    // Fast UX: create the optimistic command session immediately so the panel
    // can show "명령 수신 완료" + a live timeline before any planning runs.
    this.state.session = startSession(command, new Date().toISOString())
    this.history.addUserMessage(command)
    this.emit()

    try {
      const classification = this.classifier.classify(command)
      this.state.mode = classification.mode
      this.state.status = 'running'

      let result: JarvisExecutionResult
      switch (classification.mode) {
        case 'implementation-request':
          result = this.handleImplementation(command, classification)
          break
        case 'universal-build':
          result = this.handleUniversalBuild(command)
          break
        case 'briefing':
          // 실데이터 우선: Claude 브레인(사내 스냅샷 포함)이 살아 있으면 그쪽으로.
          // 구 AnswerService는 로컬 목업(빈 저장소)이라 운영에서 0원/0건을 확답하는
          // 문제가 있었음 — 브레인 비활성(데모·미연결)일 때만 로컬 폴백.
          result = (await this.handleBrain(command)) ?? this.handleAnswer('daily-briefing', classification, true)
          break
        case 'answer':
          result = (await this.handleBrain(command)) ?? this.handleAnswer(classification.intent, classification, false)
          break
        case 'navigation':
          result = this.handleNavigation(classification)
          break
        case 'external-action':
          result = await this.handleExternal(classification)
          break
        case 'gpt':
          result = await this.handleGpt(command, classification)
          break
        default:
          // 로컬 우선 → Claude 자비스 브레인(자유 대화+실행) → GPT 프록시 → 로컬 안내.
          result = await this.handleFreeform(command)
      }

      this.state.status = result.status
      this.state.response = result.response
      this.state.toolCalls = result.toolCalls
      this.state.answer = result.answer
      this.state.implementation = result.implementation
      this.state.universalBuild = result.universalBuild
      this.state.external = result.external
      this.state.gpt = result.gpt
      this.state.source = result.source
      this.state.mode = result.mode
      this.state.navigationTarget = result.navigationTarget ?? null
      this.state.suggestedCommands = result.suggestedCommands ?? []
      // Finalize the command session timeline for the fast-UX visual.
      const promptPacketId =
        result.implementation?.promptPacketId ?? result.universalBuild?.promptPacketId ?? null
      const base = this.state.session ?? startSession(command, new Date().toISOString())
      const session: JarvisCommandSession = finalizeSession(base, categoryFor(result.mode), {
        promptPacketId
      })
      this.state.session = session
      result.session = session
      this.history.addAssistantMessage(result.response, result.toolCalls)
      this.emit()
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : 'command failed'
      this.state.status = 'error'
      this.state.response = '명령 실행 중 문제가 발생했습니다.'
      this.state.lastError = message
      const failedSession = this.state.session ? failSession(this.state.session) : undefined
      this.state.session = failedSession
      this.history.addAssistantMessage(this.state.response)
      this.emit()
      return {
        mode: 'unknown',
        intent: 'error',
        response: this.state.response,
        toolCalls: [],
        status: 'error',
        error: message,
        session: failedSession
      }
    }
  }

  private handleImplementation(
    command: string,
    classification: JarvisClassification
  ): JarvisExecutionResult {
    const request = this.intake.intake(command, classification)
    if (!request) {
      return {
        mode: 'implementation-request',
        intent: 'implementation-request',
        response: '구현 요청을 생성하지 못했습니다. 명령을 다시 확인해 주세요.',
        toolCalls: [],
        status: 'error'
      }
    }
    // Generate a Claude Code-ready developer prompt and register it in the
    // Developer Prompt Center so the CEO can copy it and track its status. No
    // files are edited, no git runs, no external API is called.
    const generatedDeveloperPrompt = generateImplementationPrompt(request)
    const label = WORKSPACE_LABEL[request.targetWorkspace] ?? request.targetWorkspace
    const packet = developerPromptRepository.registerPacket({
      sourceType: 'developer-command',
      sourceId: request.requestId,
      title: request.title,
      targetWorkspace: label,
      interpretedGoal: request.interpretedGoal,
      promptText: generatedDeveloperPrompt,
      priority: request.priority as DeveloperPromptPriority,
      riskLevel: request.riskLevel as DeveloperPromptRiskLevel,
      approvalRequired: request.approvalRequired,
      commitMessage: `feat: ${request.title.slice(0, 60)}`
    })
    const promptPacketId = packet.success && packet.data ? packet.data.id : null

    const impl: JarvisImplementationResult = {
      requestId: request.requestId,
      title: request.title,
      interpretedGoal: request.interpretedGoal,
      targetWorkspace: request.targetWorkspace,
      priority: request.priority,
      approvalRequired: request.approvalRequired,
      riskLevel: request.riskLevel,
      nextAction: request.nextAction,
      status: request.status,
      routeTarget: request.routeTarget,
      pmPlanId: request.pmPlanId,
      routingLog: request.routingLog,
      generatedDeveloperPrompt,
      promptPacketId,
      suggestedCommands: ['보험분석 기능 다음 스프린트로 올려', '오늘 브리핑', 'FC OS에 팀별 필터 추가해']
    }
    const toolCalls: ToolCall[] = [
      this.tool('createImplementationRequest', `요청 생성: ${request.title}`),
      this.tool('generateDeveloperPrompt', `Claude Code 프롬프트 생성 · ${generatedDeveloperPrompt.length}자`),
      this.tool('routeToPmPlanner', `PM 백로그: ${request.pmPlanId ?? '—'}`),
      this.tool(
        request.approvalRequired ? 'routeToApprovalCenter' : 'routeToAutopilot',
        `경로: ${request.routeTarget}`
      )
    ]
    const response = `구현 요청을 생성했습니다. 대상: ${label} · 우선순위 ${request.priority} · 위험도 ${request.riskLevel} · 상태 ${request.status} · 경로 ${request.routeTarget}. 다음 액션: ${request.nextAction}.`
    return {
      mode: 'implementation-request',
      intent: 'implementation-request',
      response,
      toolCalls,
      status: 'completed',
      implementation: impl,
      navigationTarget: null,
      suggestedCommands: impl.suggestedCommands
    }
  }

  /**
   * Handle a Universal App Builder command ("쇼핑몰 시스템 만들어"). Turns the
   * command into a structured, locally-planned build project (modules, screens,
   * data models, AI-tool orchestration plan, Claude Code-ready developer prompt)
   * and routes it into PM / Approval / DevOS. No files edited, no external API.
   */
  private handleUniversalBuild(command: string): JarvisExecutionResult {
    const project = this.universalBuild.intake(command)
    if (!project) {
      return {
        mode: 'universal-build',
        intent: 'universal-build-command',
        response: '앱 빌드 프로젝트를 생성하지 못했습니다. 명령을 다시 확인해 주세요.',
        toolCalls: [],
        status: 'error'
      }
    }
    const nextAction =
      '생성된 개발자 프롬프트를 복사해 Claude Code에 붙여넣어 개발을 진행하세요.'
    // Track the generated prompt in the Developer Prompt Center (same queue that
    // shows developer-command prompts), so every CEO build command is copyable
    // and status-trackable in one place.
    const buildPacket = developerPromptRepository.registerPacket({
      sourceType: 'universal-build-project',
      sourceId: project.id,
      title: project.projectName,
      targetWorkspace: `앱 빌더 · ${project.appType}`,
      interpretedGoal: project.interpretedGoal,
      promptText: project.generatedDeveloperPrompt,
      priority: project.approvalRequired ? 'P1' : 'P2',
      riskLevel: project.riskLevel as DeveloperPromptRiskLevel,
      approvalRequired: project.approvalRequired,
      commitMessage: `feat: scaffold ${project.appType} app modules (${project.projectName})`
    })
    const buildPacketId = buildPacket.success && buildPacket.data ? buildPacket.data.id : null
    const universalBuild: JarvisUniversalBuildResult = {
      projectId: project.id,
      projectName: project.projectName,
      appType: project.appType,
      industry: project.industry,
      targetUsers: project.targetUsers,
      interpretedGoal: project.interpretedGoal,
      requiredModules: project.requiredModules,
      suggestedScreens: project.suggestedScreens,
      suggestedDataModels: project.suggestedDataModels,
      suggestedIntegrations: project.suggestedIntegrations,
      aiToolPlan: project.aiToolPlan,
      sprintPlan: project.sprintPlan,
      riskLevel: project.riskLevel,
      approvalRequired: project.approvalRequired,
      status: project.status,
      assumptions: project.assumptions,
      pmPlanId: project.pmPlanId,
      routingLog: project.routingLog,
      nextAction,
      generatedDeveloperPrompt: project.generatedDeveloperPrompt,
      promptPacketId: buildPacketId,
      suggestedCommands: [
        '쇼핑몰 시스템 만들어',
        '학원 관리 프로그램 만들어',
        'AI 영상 광고 제작 시스템 만들어',
        'Canva랑 Gamma랑 연결해서 제안서 자동 생성하게 해'
      ]
    }
    const toolCalls: ToolCall[] = [
      this.tool('classifyAppType', `앱 타입: ${project.appType} (${project.industry})`),
      this.tool('generateAppPlan', `모듈 ${project.requiredModules.length} · 화면 ${project.suggestedScreens.length} · 데이터 모델 ${project.suggestedDataModels.length}`),
      this.tool('planAiToolOrchestration', project.aiToolPlan.map((t) => t.toolName).join(', ')),
      this.tool('generateDeveloperPrompt', `Claude Code 프롬프트 생성 · ${project.generatedDeveloperPrompt.length}자`),
      this.tool('routeToPmPlanner', `PM 백로그: ${project.pmPlanId ?? '—'}`)
    ]
    const response = `Universal App Builder — "${project.projectName}" 프로젝트를 생성했습니다. 앱 타입 ${project.appType} · 위험도 ${project.riskLevel} · 상태 ${project.status}. ${project.approvalRequired ? 'CEO 승인이 필요합니다. ' : ''}개발자 프롬프트가 준비되었습니다. ${nextAction}`
    return {
      mode: 'universal-build',
      intent: 'universal-build-command',
      response,
      toolCalls,
      status: 'completed',
      universalBuild,
      navigationTarget: 'app-builder',
      suggestedCommands: universalBuild.suggestedCommands
    }
  }

  private handleAnswer(
    intent: string,
    classification: JarvisClassification,
    briefing: boolean
  ): JarvisExecutionResult {
    const answer = briefing ? this.answers.briefing() : this.answers.answer(intent)
    if (!answer) {
      return this.handleUnknown(classification.intent)
    }
    const toolCalls: ToolCall[] = [this.tool('readWorkspace', `${answer.sourceWorkspace} 데이터 조회`)]
    return {
      mode: briefing ? 'briefing' : 'answer',
      intent,
      response: answer.summary,
      toolCalls,
      status: 'completed',
      answer,
      navigationTarget: answer.navigationTarget,
      suggestedCommands: answer.suggestedCommands
    }
  }

  private handleNavigation(classification: JarvisClassification): JarvisExecutionResult {
    const ws = classification.targetWorkspace
    const label = WORKSPACE_LABEL[ws] ?? ws
    const info: NavInfo =
      NAV_INFO[ws] ??
      {
        summary: `${label} 화면으로 이동할 수 있습니다. 해당 워크스페이스에서 세부 현황을 확인하세요.`,
        nextAction: `${label}에서 세부 현황 확인`,
        suggested: ['오늘 브리핑', '이번 달 실적']
      }
    const commandUnderstood =
      classification.intent === 'autopilot-control' ? '오토파일럿 · 회사 운영' : `${label} 이동`
    const answer: JarvisAnswerResult = {
      commandUnderstood,
      sourceWorkspace: 'Jarvis Command Router',
      summary: info.summary,
      cards: [],
      recommendedNextAction: info.nextAction,
      navigationTarget: classification.navigationTarget,
      suggestedCommands: info.suggested
    }
    // 크리스프 확인 문구 — 클라이언트가 자동으로 화면을 열고 TTS로 이 문구를 읽는다.
    const response = classification.navigationTarget ? `네, ${label} 열게요.` : info.summary
    return {
      mode: 'navigation',
      intent: classification.intent,
      response,
      toolCalls: [this.tool('navigate', `대상: ${label} (${classification.navigationTarget ?? '—'})`)],
      status: 'completed',
      answer,
      navigationTarget: classification.navigationTarget,
      suggestedCommands: info.suggested
    }
  }

  private async handleExternal(classification: JarvisClassification): Promise<JarvisExecutionResult> {
    const key = classification.externalKey
    const target = key ? this.externals.labelFor(key) : '외부 링크'
    const suggested = ['유튜브 켜줘', '네이버 열어줘', '구글 열어줘', 'SJ OS 깃허브 열어줘']
    if (!key) {
      return {
        mode: 'external-action',
        intent: 'external-open',
        response: '열 수 있는 승인된 외부 링크를 찾지 못했습니다.',
        toolCalls: [],
        status: 'error',
        suggestedCommands: suggested
      }
    }
    const outcome = await this.externals.open(key)
    const external: JarvisExternalResult = {
      commandUnderstood: `${target} 열기`,
      target,
      action: '승인된 외부 URL을 시스템 브라우저에서 엽니다',
      url: outcome.url ?? null,
      ok: outcome.ok,
      error: outcome.error
    }
    // 크리스프한 확인 문구 — TTS로 자연스럽게 읽히도록 '을(를)' 등 표기 회피.
    const response = outcome.ok
      ? `네, ${target} 열었습니다.`
      : `${target}를 열지 못했습니다. ${outcome.error ?? '다시 시도해 주세요.'}`
    return {
      mode: 'external-action',
      intent: 'external-open',
      response,
      toolCalls: [this.tool('openExternal', `${target} · ${outcome.ok ? 'opened' : 'failed'}`)],
      status: outcome.ok ? 'completed' : 'error',
      external,
      suggestedCommands: suggested
    }
  }

  /**
   * Ask the proxy-backed GPT brain. Used as the fallback for non-deterministic
   * commands and by the UI's explicit "GPT에게 물어보기" action. When the brain
   * is disabled it returns a setup-guidance result (never throws).
   */
  async askGpt(command: string, mode?: GptMode): Promise<JarvisExecutionResult> {
    const brain = await this.gpt.ask(command, mode)
    const gpt: JarvisGptResult = {
      source: brain.source,
      mode: brain.mode,
      model: brain.model,
      disabled: brain.disabled,
      error: brain.error,
      canRetry: brain.canRetry
    }
    const toolCalls: ToolCall[] = brain.disabled
      ? []
      : [this.tool('callAiProxy', `POST /ai/chat · mode ${brain.mode} · ${brain.source}`)]
    const status = brain.success ? 'completed' : brain.disabled ? 'completed' : 'error'
    // 'disabled'/'fallback' → Fallback badge; 'gpt'/'error' → GPT badge.
    const source: JarvisSource =
      brain.source === 'disabled' || brain.source === 'fallback' ? 'fallback' : 'gpt'
    return {
      mode: 'gpt',
      intent: brain.mode,
      response: brain.answer,
      toolCalls,
      status,
      gpt,
      source,
      error: brain.error,
      suggestedCommands: [
        '오늘 조직 상황 브리핑 해줘',
        '이번 달 실적에서 문제점 분석해줘',
        '미활동 FC 관리 전략 짜줘',
        '우리 회사 앱 다음 기능 추천해줘'
      ]
    }
  }

  /** Map the classifier's GPT sub-mode string to a concrete GptMode. */
  private toGptMode(mode?: string): GptMode {
    switch (mode) {
      case 'business-briefing':
        return 'business-briefing'
      case 'implementation-planning':
        return 'implementation-planning'
      case 'strategy':
        return 'strategy'
      case 'data-question':
        return 'data-question'
      default:
        return 'general-assistant'
    }
  }

  /**
   * Handle a command classified as GPT-needed. When the brain is enabled it
   * calls the proxy; when disabled it returns a useful Korean fallback —
   * business briefings fall back to the local briefing summary so the CEO still
   * gets real local numbers.
   */
  private async handleGpt(
    command: string,
    classification: JarvisClassification
  ): Promise<JarvisExecutionResult> {
    const mode = this.toGptMode(classification.gptMode)
    if (this.gpt.isEnabled()) {
      return this.askGpt(command, mode)
    }

    // GPT 프록시가 꺼져 있으면 Claude 자비스 브레인이 대신 답한다 (전략·분석 질문).
    if (this.brain.isConfigured()) {
      const brainResult = await this.handleBrain(command)
      if (brainResult) return brainResult
    }

    // Disabled: business-briefing degrades to the local briefing (real numbers).
    if (mode === 'business-briefing') {
      const briefing = this.answers.briefing()
      const response = `${briefing.summary}\n\n[GPT proxy disabled fallback] 위 내용은 로컬 데이터 요약입니다. 심층 분석/전략 코멘트는 GPT 브레인을 활성화하면 제공됩니다.`
      return {
        mode: 'gpt',
        intent: 'business-briefing',
        response,
        toolCalls: [this.tool('localBriefingFallback', 'GPT 비활성화 · 로컬 브리핑 요약')],
        status: 'completed',
        gpt: { source: 'fallback', mode: 'business-briefing', disabled: true, canRetry: false },
        source: 'fallback',
        answer: briefing,
        navigationTarget: briefing.navigationTarget,
        suggestedCommands: briefing.suggestedCommands
      }
    }

    // Other GPT modes: return the labeled disabled-fallback guidance.
    return this.askGpt(command, mode)
  }

  /**
   * 규칙 라우터가 못 알아들은 명령의 폴백 체인:
   * ① 결정적 레거시 파서(무료·로컬) → ② Claude 자비스 브레인(자유 대화+실행)
   * → ③ GPT 프록시(선택 설정) → ④ 로컬 예시 안내. 어떤 단계도 throw하지 않는다.
   */
  private async handleFreeform(command: string): Promise<JarvisExecutionResult> {
    // 0) 인사·잡담·자기소개·도움말 — 백엔드 없이도 항상 즉시 응답 (배포와 무관).
    const small = this.smalltalkReply(command)
    if (small) return small
    const parsed = this.parser.parse(command)
    if (parsed.intent !== 'unknown') return this.handleUnknown(command)
    if (this.brain.isConfigured()) {
      const result = await this.handleBrain(command)
      if (result) return result
    }
    if (this.gpt.isEnabled()) return this.askGpt(command)
    return this.handleUnknown(command)
  }

  /** 스몰토크 응답 헬퍼 — 대화 버블 + 후속 추천 (로컬, 출처 표기 없음). */
  private smalltalk(response: string, suggested: string[]): JarvisExecutionResult {
    return { mode: 'brain', intent: 'smalltalk', response, toolCalls: [], status: 'completed', suggestedCommands: suggested }
  }

  /**
   * 인사·감사·자기소개·안부·도움말을 로컬 규칙으로 즉시 응답한다. 자비스가
   * "인사도 안 받는" 문제를 브레인 배포와 무관하게 해결한다. 해당 없으면 null.
   */
  private smalltalkReply(command: string): JarvisExecutionResult | null {
    const t = command.toLowerCase().replace(/\s+/g, '')
    if (!t) return null
    const has = (arr: string[]): boolean => arr.some((k) => t.includes(k.replace(/\s+/g, '')))
    const isCeo = this.appMode === 'ceo'
    const addr = isCeo ? '대표님' : ''
    const sugg = isCeo
      ? ['오늘 조직 상황 브리핑 해줘', '오늘 일정', '이번 달 실적', '우리 회사 앱 다음 기능 추천해줘']
      : ['오늘 일정', '이번 달 실적', '클로징 예정 고객', '보험 백과사전 열어줘']

    // 감사 — '고마워/감사'가 인사보다 먼저 (감사합니다에 '안'이 없지만 우선순위 명확화).
    if (has(['고마워', '고맙', '감사', 'thank', 'thx', '수고'])) {
      return this.smalltalk(`${addr ? addr + ', ' : ''}천만에요. 필요하시면 언제든 다시 불러 주세요. 무엇을 도와드릴까요?`, sugg)
    }
    // 자기소개 / 정체
    if (has(['누구야', '누구니', '누구세요', '네가누구', '너뭐야', '넌뭐', '정체', '자기소개', '이름이뭐', 'whoareyou', '뭐하는'])) {
      return this.smalltalk(
        `저는 ${BRAND.name}의 AI 업무 어시스턴트 "자비스"입니다. ${addr ? addr + '의 ' : ''}일정·실적·고객 조회, 보험 실무 상담, 화면 이동, 개발 요청까지 도와드립니다. 편하게 말씀만 하세요.`,
        sugg
      )
    }
    // 도움말 / 기능
    if (has(['뭐할수있', '무엇을할수', '기능이뭐', '도움말', '사용법', '어떻게써', '뭐해줄', 'help', '메뉴얼', '매뉴얼'])) {
      return this.smalltalk(
        [
          '이렇게 도와드릴 수 있어요:',
          '• 업무 조회 — "오늘 일정", "이번 달 실적", "클로징 예정 고객"',
          '• 보험 실무 — "갱신 고객 화법 알려줘", "갑상선 결절 고객 어떤 보험" (AI 대화)',
          '• 화면 이동 — "고객관리 열어줘", "사전심사 열어줘"',
          '• 음성 — 마이크 버튼을 누르고 말씀하세요.'
        ].join('\n'),
        sugg
      )
    }
    // 안부
    if (has(['잘지내', '잘있었', '어떻게지내', '뭐하고있', '뭐해', '심심', '바빠'])) {
      return this.smalltalk(`${addr ? addr + ', ' : ''}저는 언제나 대기 중입니다. 오늘 업무부터 챙겨 드릴까요? 일정이나 실적을 바로 확인해 드릴 수 있어요.`, sugg)
    }
    // 인사 (마지막 — 가장 광범위)
    if (has(['안녕', '하이', '헬로', '반가', '좋은아침', '굿모닝', '굿애프터', '굿이브닝', 'hello', 'hihi', 'ㅎㅇ', '방가'])) {
      return this.smalltalk(
        `${addr ? addr + ', ' : ''}안녕하세요! 자비스입니다. 오늘도 힘차게 시작해 볼까요? 일정·실적·고객 조회부터 보험 실무 질문까지 무엇이든 말씀해 주세요.`,
        sugg
      )
    }
    return null
  }

  /**
   * Claude 자비스 브레인 — 챗GPT처럼 자유 대화하고 화면 이동 액션·후속 추천을
   * 함께 돌려준다. 최근 대화 맥락(현재 명령 포함)을 전달해 대화가 이어진다.
   * 미배포/미설정이면 null을 반환해 다음 폴백으로 넘어간다.
   */
  private async handleBrain(command: string): Promise<JarvisExecutionResult | null> {
    // 사내 실시간 스냅샷(오늘 일정·실적·고객·출근)을 모아 함께 보낸다 — 실패해도
    // 빈 문자열로 진행 (스냅샷은 보조 정보, 대화를 막지 않는다).
    const context = await buildJarvisContext()
    const brain = await this.brain.chat(this.history.getEntries(), this.appMode, context)
    if (!brain.ok) {
      if (brain.disabled) return null
      return {
        mode: 'brain',
        intent: 'free-chat',
        response: `자비스 브레인 연결에 실패했습니다: ${brain.error ?? '알 수 없는 오류'} 잠시 후 다시 시도해 주세요.`,
        toolCalls: [],
        status: 'error',
        source: 'brain',
        error: brain.error,
        suggestedCommands: [command]
      }
    }
    return {
      mode: 'brain',
      intent: 'free-chat',
      response: brain.reply ?? '',
      toolCalls: [this.tool('callJarvisBrain', `Claude 자유 대화 · ${this.appMode === 'ceo' ? '대표' : '직원'} 모드`)],
      status: 'completed',
      source: 'brain',
      navigationTarget: brain.navigate ?? null,
      suggestedCommands: brain.suggested ?? []
    }
  }

  private handleUnknown(command: string): JarvisExecutionResult {
    // Fall back to the legacy parser/executor for backwards compatibility.
    const parsed = this.parser.parse(command)
    if (parsed.intent !== 'unknown') {
      const routed = this.router.route(parsed)
      const legacy = this.executor.execute(routed)
      return {
        mode: 'answer',
        intent: legacy.intent,
        response: legacy.response,
        toolCalls: legacy.toolCalls,
        status: legacy.status
      }
    }
    const isCeo = this.appMode === 'ceo'
    const addr = isCeo ? '대표님, ' : ''
    return {
      mode: 'unknown',
      intent: 'unknown',
      response: [
        `${addr}방금 말씀은 아직 정확히 이해하지 못했어요. 아래처럼 말씀해 주시면 바로 처리할게요 — 자연스러운 대화형 답변은 자비스 AI(브레인)가 켜지면 더 풍부해집니다.`,
        '• 업무 질문: "오늘 브리핑", "오늘 FC 출근 현황", "이번 달 실적", "미완료 활동", "클로징 예정 고객"',
        '• 화면 이동: "FC OS", "고객 워크스페이스", "오토파일럿 열어줘", "승인센터"',
        '• 회사 운영: "회사 시작", "운영 루프 시작"',
        '• 구현 요청: "FC OS에 팀별 필터 추가해", "고객 워크스페이스 개선해", "자비스가 오토파일럿 실행하게 해"'
      ].join('\n'),
      toolCalls: [],
      status: 'completed',
      source: 'local',
      gpt: {
        source: 'disabled',
        mode: 'unknown-fallback',
        disabled: true,
        canRetry: false
      },
      suggestedCommands: [
        '오늘 브리핑',
        'FC OS',
        '오토파일럿 열어줘',
        '회사 시작',
        'FC OS에 팀별 필터 추가해',
        '자비스가 오토파일럿 실행하게 해'
      ]
    }
  }

  getParsedCommand(raw: string): ParsedCommand {
    return this.parser.parse(raw)
  }
}

export const jarvisService = new JarvisService()
export default JarvisService
