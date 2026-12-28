import { randomUUID } from 'node:crypto'
import type { Logger } from './logger'

/**
 * 겹침 방지 — 워커를 두 대(사무실·집)에 깔아 두고 번갈아 쓸 때 **한 대만 일하게** 한다.
 *
 * 규칙: 나중에 켠 PC 가 일하고, 먼저 켜진 PC 는 쉰다.
 *  - 먼저 켜진 PC 가 고객을 처리하는 중이면, 그 고객이 끝날 때까지 기다렸다가 이어받는다.
 *  - 처리 중이던 PC 의 신호가 staleMs(2분) 동안 없으면 꺼진 것으로 보고 이어받는다.
 *  - 쉬게 된 PC 는 스스로 다시 일하지 않는다(동의서 저장은 사람이 해야 한다). 껐다 켜면 다시 일한다.
 *
 * 표시는 서버 app_settings 에 **회원(직원)별 한 줄**(`registration_worker_slot:<staff_id>`)로 둔다.
 * 워커가 로그인한 직원의 표시만 읽고 쓰므로, 다른 회원이 자기 PC 에서 워커를 켜도
 * 이 PC 는 '쉼'으로 꺼지지 않는다(각자는 각자 PC 안에서만 한 대).
 * 바꿀 때마다 "내가 읽은 값 그대로일 때만" 쓰므로 같은 회원의 두 대가 동시에 켜져도 한 대만 성공한다.
 * PC 시계가 서로 달라도 되도록, 신호가 끊겼는지는 상대가 적은 시각이 아니라
 * "값이 안 바뀐 채 지난 시간"으로 잰다.
 *
 * ⚠ 표시에는 PC 이름·시각·처리 중 여부만 넣는다. 고객 정보는 넣지 않는다. 시험 모드에서도 쓴다.
 */

/** 옛 전 회원 공용 키 — 더 이상 쓰지 않는다(회원별 키는 workerSlotKey 참고). */
export const WORKER_SLOT_KEY = 'registration_worker_slot'
export const WORKER_SLOT_PREFIX = 'registration_worker_slot'

/** 회원(직원)별 락 키 — `registration_worker_slot:<staff_id>` */
export function workerSlotKey(staffId: string | null | undefined): string {
  const id = String(staffId ?? '').trim()
  if (!id) throw new Error('회원별 워커 락 키를 만들려면 로그인한 직원 ID(staff_id)가 필요합니다.')
  return `${WORKER_SLOT_PREFIX}:${id}`
}

export interface WorkerSlotRow {
  exists: boolean
  value: string | null
}

export interface WorkerSlotStore {
  readWorkerSlot(): Promise<WorkerSlotRow>
  /** prev 가 지금도 그대로일 때만 바꾼다. 그 사이 바뀌었으면 false. */
  writeWorkerSlot(prev: WorkerSlotRow, value: string): Promise<boolean>
}

interface PcMark {
  id: string
  name: string
  since: string
}

export interface WorkerSlot {
  v: 1
  /** 지금 일하는 PC */
  holder: PcMark | null
  /** 고객을 처리하는 중인지 */
  busy: boolean
  /** 처리 중일 때 갱신하는 마지막 신호 */
  beat: string
  /** 처리가 끝나기를 기다리는, 나중에 켠 PC */
  next: PcMark | null
  /** 지금 일하는 PC 가 할 수 있는 추가 기능(예: 'coverage-analysis') — 없으면 적지 않는다 */
  feat?: string[]
}

export interface WorkerLeaseOptions {
  store: WorkerSlotStore
  /** 화면·서버에 보일 PC 이름 */
  name: string
  /** 로그인한 직원 ID — 회원별 락(workerSlotKey(staffId))의 주인. 표시에는 쓰지 않고 검증만 한다. */
  staffId?: string | null
  dryRun: boolean
  logger: Pick<Logger, 'info' | 'warn' | 'error'>
  id?: string
  /** 이 PC 가 할 수 있는 추가 기능 — 앱이 이 표시를 보고 단추를 보여 준다 */
  features?: string[]
  now?: () => number
  beatMs?: number
  /** 일감이 없어 놀고 있을 때도 살아 있음을 남기는 신호 주기 — 기본 60초. 0 이하면 끈다. */
  idleBeatMs?: number
  staleMs?: number
  opTimeoutMs?: number
}

export interface WorkerLease {
  /** 지금 이 PC 가 일할 차례인지 확인하고, 아니면 이어받기를 시도한다. */
  myTurn(): Promise<boolean>
  /** 고객 1건을 시작하기 직전 — false 면 시작하지 않는다. true 면 반드시 end() 를 부른다. */
  begin(): Promise<boolean>
  end(): Promise<void>
  /** 되돌릴 수 없는 일(제출·팩스) 직전에 아직 이 PC 차례인지 서버에서 다시 확인한다. */
  confirm(): Promise<boolean>
  /** 하던 고객까지만 마치고 표시를 지운다. 하던 고객이 없으면 바로 지운다. */
  stop(): Promise<void>
  /** 표시를 바로 지운다. */
  release(): Promise<void>
  /** 다른 PC 에 넘겨주고 쉬는 중인지 */
  isResting(): boolean
  /** 다른 PC 가 하던 고객을 마치기를 기다리는 중인지 */
  isWaitingForOther(): boolean
}

const EMPTY_SLOT: WorkerSlot = { v: 1, holder: null, busy: false, beat: '', next: null }
const MAX_TRIES = 6

function parseMark(raw: unknown): PcMark | null {
  const m = raw as Partial<PcMark> | null | undefined
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id) return null
  return { id: m.id, name: String(m.name ?? '') || '이름 없는 PC', since: String(m.since ?? '') }
}

function parseFeatures(raw: unknown): { feat?: string[] } {
  const feat = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x !== '') : []
  return feat.length > 0 ? { feat } : {}
}

/** 서버 값 → 표시. 비었거나 깨진 값은 "아무도 일하지 않음"으로 본다. */
export function parseWorkerSlot(value: string | null | undefined): WorkerSlot {
  if (!value) return EMPTY_SLOT
  try {
    const raw = JSON.parse(value)
    if (!raw || typeof raw !== 'object') return EMPTY_SLOT
    return {
      v: 1,
      holder: parseMark(raw.holder),
      busy: raw.busy === true,
      beat: String(raw.beat ?? ''),
      next: parseMark(raw.next),
      ...parseFeatures(raw.feat)
    }
  } catch {
    return EMPTY_SLOT
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('서버 응답이 늦습니다')), ms)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}

export function createWorkerLease(opts: WorkerLeaseOptions): WorkerLease {
  const { store, dryRun, logger } = opts
  // 회원별 락 — staffId 가 있으면 키가 만들어지는지(빈 값이 아닌지) 먼저 확인한다.
  if (opts.staffId !== undefined && opts.staffId !== null) workerSlotKey(opts.staffId)
  const now = opts.now ?? (() => Date.now())
  const beatMs = opts.beatMs ?? 15_000
  const idleBeatMs = opts.idleBeatMs ?? 60_000
  const staleMs = opts.staleMs ?? 120_000
  const opTimeoutMs = opts.opTimeoutMs ?? 10_000
  const mineFeatures = parseFeatures(opts.features)
  const me: PcMark = { id: opts.id ?? randomUUID(), name: opts.name, since: new Date(now()).toISOString() }

  // waiting: 아직 차례를 받지 못함 · holding: 이 PC 차례 · resting: 다른 PC 에 넘김 · stopped: 끄는 중
  let state: 'waiting' | 'holding' | 'resting' | 'stopped' = 'waiting'
  let inCustomer = false
  let stopRequested = false
  let beatTimer: ReturnType<typeof setInterval> | null = null
  let idleTimer: ReturnType<typeof setInterval> | null = null
  /** 내가 "끝나면 이어받겠다"고 적어 둔 상대 */
  let waitingFor: string | null = null
  let seenSignal = ''
  let seenAt = 0
  let lastNotice = ''

  const stamp = (): string => new Date(now()).toISOString()

  /** 같은 안내를 15초마다 되풀이하지 않는다. */
  function notice(level: 'info' | 'warn' | 'error', message: string): void {
    if (message === lastNotice) return
    lastNotice = message
    logger[level](message)
  }

  // 신호 타이머와 본 작업이 표시를 동시에 바꾸지 않게 한 줄로 세운다.
  let queue: Promise<unknown> = Promise.resolve()
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  /**
   * 읽고 → 판단하고 → 그대로일 때만 쓴다. decide 가 slot 을 주면 쓰고, 아니면 result 로 끝낸다.
   * 그 사이 다른 PC 가 바꿨으면 처음부터 다시 한다.
   */
  async function change<T>(decide: (cur: WorkerSlot) => { slot?: WorkerSlot; result: T }): Promise<T> {
    let refused: string | null | undefined
    for (let i = 0; i < MAX_TRIES; i += 1) {
      const row = await withTimeout(store.readWorkerSlot(), opTimeoutMs)
      // 아무도 바꾸지 않았는데 쓰기가 안 됐다 = 이 계정에 표시를 쓸 권한이 없다(RLS).
      if (refused !== undefined && row.value === refused) {
        throw new Error('이 SJ 계정은 표시를 남길 권한이 없습니다(재직 직원 계정으로 로그인 필요)')
      }
      const { slot, result } = decide(parseWorkerSlot(row.value))
      if (!slot) return result
      if (await withTimeout(store.writeWorkerSlot(row, JSON.stringify(slot)), opTimeoutMs)) return result
      refused = row.exists ? row.value : undefined
    }
    throw new Error('다른 PC 와 동시에 바꾸고 있어 표시를 남기지 못했습니다')
  }

  function rest(other: PcMark | null): void {
    const lostWhileWorking = inCustomer
    state = 'resting'
    stopBeat()
    notice(
      'warn',
      `${other ? `'${other.name}'` : '다른 PC'}에서 워커를 켰습니다 — 이 PC('${me.name}')는 쉽니다. ` +
        `${lostWhileWorking && !dryRun ? '지금 하던 고객은 제출·팩스를 하지 않습니다. ' : ''}` +
        '여기서 다시 일하려면 Ctrl+C 로 끄고 다시 켜 주세요.'
    )
  }

  type Outcome = { turn: true; from?: PcMark | null } | { turn: false; restFor?: PcMark | null; waitFor?: PcMark }

  /** 아직 차례가 아닐 때 — 비어 있거나 놀고 있거나 꺼졌으면 이어받고, 처리 중이면 기다린다고 적는다. */
  async function claim(busy: boolean): Promise<boolean> {
    const out = await change<Outcome>((cur) => {
      const mine: WorkerSlot = { v: 1, holder: me, busy, beat: stamp(), next: null, ...mineFeatures }
      // 저장은 됐는데 응답만 못 받은 경우
      if (cur.holder?.id === me.id) return { slot: { ...mine, next: cur.next }, result: { turn: true } }
      // 기다리는 사이 나보다 늦게 켠 PC 가 왔으면 물러난다.
      if (waitingFor) {
        if (cur.next && cur.next.id !== me.id) return { result: { turn: false, restFor: cur.next } }
        if (!cur.next && cur.holder && cur.holder.id !== waitingFor) {
          return { result: { turn: false, restFor: cur.holder } }
        }
      }
      if (cur.holder && cur.busy) {
        const signal = `${cur.holder.id}|${cur.beat}`
        if (signal !== seenSignal) {
          seenSignal = signal
          seenAt = now()
        }
        if (now() - seenAt < staleMs) {
          const result: Outcome = { turn: false, waitFor: cur.holder }
          return cur.next?.id === me.id ? { result } : { slot: { ...cur, next: me }, result }
        }
      }
      return { slot: mine, result: { turn: true, from: cur.holder } }
    })
    if (out.turn) {
      state = 'holding'
      waitingFor = null
      startIdleBeat()
      notice(
        'info',
        `이 PC('${me.name}')가 일합니다.` +
          (out.from ? ` 먼저 켜져 있던 '${out.from.name}'은(는) 쉽니다.` : '') +
          ' 다른 곳에서 워커를 켜면 이 PC 는 자동으로 쉽니다.'
      )
      return true
    }
    if (out.waitFor) {
      waitingFor = out.waitFor.id
      notice(
        'info',
        `'${out.waitFor.name}'에서 고객을 처리하는 중입니다 — 끝나면 이 PC('${me.name}')가 이어받습니다. ` +
          `(그쪽 신호가 ${Math.round(staleMs / 60_000)}분 동안 없으면 바로 이어받습니다)`
      )
      return false
    }
    rest(out.restFor ?? null)
    return false
  }

  /** 이 PC 차례일 때 — 아직 내 차례인지 보고 처리 중 여부·신호를 갱신한다. */
  async function renew(busy: boolean, mayHandOver: boolean): Promise<boolean> {
    const out = await change<Outcome>((cur) => {
      if (cur.holder?.id !== me.id) return { result: { turn: false, restFor: cur.holder ?? cur.next } }
      if (mayHandOver && cur.next) {
        return { slot: { ...cur, holder: null, busy: false, beat: stamp() }, result: { turn: false, restFor: cur.next } }
      }
      // 놀고 있을 때는 읽기만 한다 — 언제든 바로 이어받을 수 있어 신호가 필요 없다.
      if (!busy && !cur.busy) return { result: { turn: true } }
      return { slot: { ...cur, busy, beat: stamp() }, result: { turn: true } }
    })
    if (out.turn) return true
    rest(out.restFor ?? null)
    return false
  }

  /** 서버에 표시를 못 남길 때 — 시험 모드는 알리고 계속, 실제 발송 모드는 멈춘다. */
  function onStoreError(e: unknown): boolean {
    const why = e instanceof Error ? e.message : String(e)
    if (dryRun) {
      notice('warn', `겹침 방지 표시를 확인하지 못했습니다(${why}) — 시험 모드라 계속합니다. 다른 PC 의 워커는 꺼 주세요.`)
      return true
    }
    notice('error', `겹침 방지 표시를 확인하지 못했습니다(${why}) — 두 번 보내지 않도록 멈춥니다. 다음 확인 때 다시 시도합니다.`)
    return false
  }

  async function take(busy: boolean): Promise<boolean> {
    if (state === 'resting' || state === 'stopped') return false
    try {
      return state === 'holding' ? await renew(busy, true) : await claim(busy)
    } catch (e) {
      return onStoreError(e)
    }
  }

  function stopBeat(): void {
    if (beatTimer) clearInterval(beatTimer)
    beatTimer = null
    if (idleTimer) clearInterval(idleTimer)
    idleTimer = null
  }

  /**
   * 이 PC 차례인데 처리할 고객이 없을 때(놀고 있을 때)도 ~1분마다 신호(beat)를 갱신한다.
   * 화면의 `PC 워커 상태` 배지가 일감이 0건이어도 '켜짐'으로 보이게 하려는 것 — 기존 키·기존 형식 그대로,
   * PC 이름·시각·처리 중 여부만 남기고 고객 정보는 넣지 않는다. 잠깐 실패해도 작업은 계속한다.
   */
  function startIdleBeat(): void {
    if (idleTimer || idleBeatMs <= 0) return
    idleTimer = setInterval(() => {
      void inOrder(async () => {
        if (state !== 'holding' || inCustomer) return
        await idleBeat().catch(() => undefined)
      })
    }, idleBeatMs)
    idleTimer.unref() // 신호 타이머 때문에 프로그램이 안 꺼지는 일이 없게
  }

  /** 놀고 있을 때 신호 갱신 — 내 차례가 아니게 됐으면 쉰다. */
  async function idleBeat(): Promise<void> {
    const out = await change<Outcome>((cur) => {
      if (cur.holder?.id !== me.id) return { result: { turn: false, restFor: cur.holder ?? cur.next } }
      // 고객을 처리 중이면 그쪽 신호 타이머(beatTimer)가 갱신한다.
      if (cur.busy) return { result: { turn: true } }
      return { slot: { ...cur, beat: stamp() }, result: { turn: true } }
    })
    if (!out.turn) rest(out.restFor ?? null)
  }

  async function releaseNow(): Promise<void> {
    stopBeat()
    if (state === 'resting' || state === 'stopped') {
      state = 'stopped'
      return
    }
    state = 'stopped'
    try {
      await change<void>((cur) => {
        if (cur.holder?.id === me.id) {
          return { slot: { ...cur, holder: null, busy: false, beat: stamp() }, result: undefined }
        }
        if (cur.next?.id === me.id) return { slot: { ...cur, next: null }, result: undefined }
        return { result: undefined }
      })
    } catch {
      logger.warn('겹침 방지 표시를 지우지 못했습니다 — 다른 PC 는 그대로 켜면 됩니다(처리 중이었다면 2분 뒤 이어받습니다).')
    }
  }

  return {
    myTurn: () => inOrder(() => take(false)),
    begin: () =>
      inOrder(async () => {
        if (stopRequested || !(await take(true))) return false
        inCustomer = true
        stopBeat()
        beatTimer = setInterval(() => {
          void inOrder(async () => {
            if (state !== 'holding' || !inCustomer) return
            // 잠깐 끊긴 것은 다음 신호 때 다시 한다. 제출·팩스 직전에는 confirm() 이 따로 확인한다.
            await renew(true, false).catch(() => undefined)
          })
        }, beatMs)
        beatTimer.unref() // 신호 타이머 때문에 프로그램이 안 꺼지는 일이 없게
        return true
      }),
    end: () =>
      inOrder(async () => {
        stopBeat()
        inCustomer = false
        if (stopRequested) return releaseNow()
        if (state === 'holding') {
          await renew(false, true).catch(() => undefined)
          if (state === 'holding') startIdleBeat()
        }
      }),
    confirm: () =>
      inOrder(async () => {
        if (state !== 'holding') return false
        try {
          return await renew(true, false)
        } catch (e) {
          return onStoreError(e)
        }
      }),
    stop: () => {
      stopRequested = true
      return inOrder(async () => {
        if (!inCustomer) await releaseNow()
      })
    },
    release: () => {
      stopRequested = true
      return inOrder(releaseNow)
    },
    isResting: () => state === 'resting',
    isWaitingForOther: () => state === 'waiting' && waitingFor !== null
  }
}
