import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  Loader2,
  Play,
  Save,
  ScanSearch,
  ShieldCheck
} from 'lucide-react'
import { isElectronRuntime } from '@renderer/navigation/appTarget'
import {
  buildKbExtractConsoleSnippet,
  describeKbPayload,
  type KbAutoRegisterStatus,
  type KbCustomerPayload,
  type KbExtractResult,
  type KbFillReport
} from '@shared/insurerAutoRegister/kbInsure'

/**
 * KB손해보험 고객등록 자동 입력 패널 — 고객등록 현황(관리자) 카드 안에서 펼쳐 쓴다.
 *
 * · Electron 데스크톱(윈도우 PC): [KB스마트비서 열기] → 직접 로그인 → [자동 입력 실행].
 *   최종 저장/등록/제출 버튼은 절대 자동 클릭하지 않는다(화면 확인 후 설계사가 직접 클릭).
 *   주민등록번호는 메모리에서만 쓰고 저장·표시하지 않는다.
 * · 웹 PWA: 자동 입력은 실행되지 않고, 1회용 '셀렉터 추출 스니펫'만 복사할 수 있다.
 */

interface KbPanelCustomer {
  name?: string
  rrn?: string
  phone?: string
  address?: string
}

const SKIP_REASON_LABEL: Record<string, string> = {
  'already-filled': '이미 값이 있음',
  'already-checked': '이미 체크됨',
  'disabled-or-readonly': '비활성/읽기전용',
  'longer-than-maxlength': '입력칸 길이보다 김',
  'no-matching-option': '맞는 선택지 없음'
}

function kbApi(): Window['sj']['kbAutoRegister'] | undefined {
  return typeof window !== 'undefined' ? window.sj?.kbAutoRegister : undefined
}

export default function KbAutoRegisterPanel({ customer }: { customer: KbPanelCustomer }): JSX.Element {
  const electron = useMemo(() => isElectronRuntime(), [])
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<KbAutoRegisterStatus | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [report, setReport] = useState<KbFillReport | null>(null)
  const [extractInfo, setExtractInfo] = useState<KbExtractResult | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [email, setEmail] = useState('')
  const [configText, setConfigText] = useState('')
  const [showConfig, setShowConfig] = useState(false)

  const payload: KbCustomerPayload = useMemo(
    () => ({
      name: customer.name ?? '',
      rrn: customer.rrn ?? '',
      phone: customer.phone ?? '',
      address: customer.address ?? '',
      email: email.trim() || undefined
    }),
    [customer.name, customer.rrn, customer.phone, customer.address, email]
  )

  const preview = useMemo(() => describeKbPayload(payload), [payload])

  const refresh = useCallback(async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    try {
      const st = await api.status()
      setStatus(st)
    } catch {
      /* 무시 — 다음 조작에서 다시 확인 */
    }
  }, [])

  useEffect(() => {
    if (!open || !electron) return
    const api = kbApi()
    if (!api) return
    void refresh()
    const off = api.onStateChange((st) => setStatus(st))
    return () => {
      off()
    }
  }, [open, electron, refresh])

  const loadConfig = async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    setBusy('config')
    try {
      const res = await api.getConfig()
      if (res.ok && res.text) setConfigText(res.text)
    } finally {
      setBusy(null)
    }
  }

  const openPortal = async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    setBusy('open')
    setMessage(null)
    try {
      const res = await api.openPortal()
      if (!res.ok) setMessage({ ok: false, text: res.error ?? 'KB 창을 열지 못했습니다.' })
      else setMessage({ ok: true, text: 'KB스마트비서 창을 열었습니다. 직접 로그인(MiAgent·등록PC·인증서) 후 고객등록 화면으로 이동해 주세요.' })
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const runFill = async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    setBusy('fill')
    setMessage(null)
    setReport(null)
    try {
      const res = await api.fill(payload, { fillConsent: true })
      if (res.report) setReport(res.report)
      if (res.ok) {
        setMessage({ ok: true, text: res.report?.message ?? `${res.report?.filled.length ?? 0}개 칸을 채웠습니다.` })
      } else {
        setMessage({ ok: false, text: res.error ?? res.report?.message ?? '채운 칸이 없습니다.' })
      }
      await refresh()
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : '자동 입력 실행 중 오류가 났습니다.' })
    } finally {
      setBusy(null)
    }
  }

  const runExtract = async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    setBusy('extract')
    setMessage(null)
    setExtractInfo(null)
    try {
      const res = await api.extract()
      setExtractInfo(res)
      if (res.configText) setConfigText(res.configText)
      if (res.ok) {
        setShowConfig(true)
        setMessage({
          ok: true,
          text: `화면의 입력칸 ${res.fieldCount ?? 0}개를 읽어 ${res.mappedCount ?? 0}개 셀렉터를 ${res.saved ? 'kb-selectors.json 에 저장' : '만들었'}습니다.`
        })
      } else {
        setMessage({ ok: false, text: res.error ?? '셀렉터를 추출하지 못했습니다.' })
      }
      await refresh()
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : '셀렉터 추출 중 오류가 났습니다.' })
    } finally {
      setBusy(null)
    }
  }

  const saveConfig = async (): Promise<void> => {
    const api = kbApi()
    if (!api) return
    setBusy('save')
    setMessage(null)
    try {
      const res = await api.saveConfig(configText)
      if (res.ok) {
        if (res.text) setConfigText(res.text)
        setMessage({
          ok: true,
          text: `kb-selectors.json 저장 완료${res.warnings && res.warnings.length > 0 ? ` (${res.warnings.join(' / ')})` : ''}`
        })
      } else {
        setMessage({ ok: false, text: res.error ?? '설정을 저장하지 못했습니다.' })
      }
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const copySnippet = async (): Promise<void> => {
    const snippet = buildKbExtractConsoleSnippet()
    try {
      await navigator.clipboard.writeText(snippet)
      setMessage({
        ok: true,
        text: '셀렉터 추출 스니펫을 클립보드에 복사했습니다. KB 고객등록 화면의 Chrome/Edge 개발자도구 Console 에 붙여넣어 실행하세요.'
      })
    } catch {
      setMessage({ ok: false, text: '클립보드 복사가 막혔습니다. 데스크톱 앱의 [화면 셀렉터 추출]을 사용해 주세요.' })
    }
  }

  const statusLine = (): string => {
    if (!status) return '상태 확인 중…'
    const kb = status.open ? 'KB 창 열림' : 'KB 창 닫힘'
    const cfg = status.hasConfig ? `셀렉터 설정 ${status.configFieldCount}개` : '셀렉터 없음(라벨 자동 매칭)'
    return `${kb} · ${cfg}`
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-lg bg-[#0e1e3a] px-3 py-1.5 text-[12.5px] font-bold text-white transition hover:bg-[#1b2f57]"
      >
        <ShieldCheck className="h-3.5 w-3.5 text-[#e6c877]" />
        {open ? 'KB손보 자동 입력 닫기' : 'KB손보 자동 입력 준비'}
      </button>

      {open ? (
        <div className="mt-2 rounded-xl border border-[#c7d7f5] bg-[#f5f8ff] p-3 text-[#0e1e3a]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-extrabold text-[#0e1e3a]">KB손해보험 고객등록 자동 입력</span>
            <span className="rounded-full bg-[#e0f2fe] px-2 py-0.5 text-[11.5px] font-bold text-[#075985]">
              {electron ? '내 PC(데스크톱) 실행' : 'PC 앱에서 실행 · 여기선 스니펫만'}
            </span>
          </div>

          <p className="mt-1.5 text-[12.5px] leading-5 text-[#334155]">
            <b className="text-[#0e1e3a]">최종 [저장·등록·제출] 버튼은 절대 자동 클릭하지 않습니다.</b> 입력칸만 채우니 화면에서
            내용을 확인한 뒤 직접 눌러 주세요. 주민등록번호는 메모리에서만 쓰고 로그·파일·DB에 저장하지 않습니다.
          </p>

          {/* 지금 채울 수 있는 항목 미리보기 (값 아님 — 준비 여부만) */}
          <div className="mt-2 flex flex-wrap gap-1">
            {preview.map((p) => (
              <span
                key={p.key}
                className={[
                  'rounded-full px-2 py-0.5 text-[11.5px] font-semibold',
                  p.ready ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#f1f5f9] text-[#64748b]'
                ].join(' ')}
              >
                {p.keyLabel} {p.ready ? '✓' : '–'}
              </span>
            ))}
          </div>

          {electron ? (
            <>
              <div className="mt-2 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#334155]">
                {statusLine()}
                {status?.configPath ? (
                  <span className="ml-1 break-all font-mono text-[10.5px] font-normal text-[#64748b]">{status.configPath}</span>
                ) : null}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-[12px] font-semibold text-[#475569]">
                  이메일(선택)
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="고객 이메일 — 있을 때만 입력"
                    className="w-52 rounded-lg border border-[#cbd5e1] bg-white px-2 py-1 text-[12.5px] text-[#0e1e3a] outline-none focus:border-[#1b64da]"
                  />
                </label>
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void openPortal()}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#1b64da] bg-white px-2.5 py-1.5 text-[12.5px] font-bold text-[#1b64da] transition hover:bg-[#e8f3ff] disabled:opacity-50"
                >
                  {busy === 'open' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ExternalLink className="h-3.5 w-3.5" />}
                  ① KB스마트비서 열기
                </button>
                <button
                  type="button"
                  onClick={() => void runFill()}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[12.5px] font-bold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {busy === 'fill' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  ② 자동 입력 실행
                </button>
                <button
                  type="button"
                  onClick={() => void runExtract()}
                  disabled={busy !== null}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-[#334155] transition hover:bg-[#f8fafc] disabled:opacity-50"
                >
                  {busy === 'extract' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanSearch className="h-3.5 w-3.5" />}
                  ③ 화면 셀렉터 추출·저장
                </button>
                <button
                  type="button"
                  onClick={() => void copySnippet()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-[#475569] transition hover:bg-[#f8fafc]"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" /> 콘솔 스니펫 복사
                </button>
              </div>

              <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[12px] leading-5 text-[#475569]">
                <li>[① KB스마트비서 열기] → 열린 창에서 직접 로그인(MiAgent·등록PC·공동인증서) → <b>고객등록 화면</b>으로 이동</li>
                <li>처음 한 번만 [③ 화면 셀렉터 추출·저장] (실제 칸 이름을 읽어 kb-selectors.json 저장 · 개인정보 값은 읽지 않음)</li>
                <li>[② 자동 입력 실행] → 화면에서 내용 확인 → <b>등록/저장 버튼은 직접 클릭</b></li>
              </ol>
              <p className="mt-1 text-[11.5px] text-[#64748b]">
                ※ SJ-OS 창에서 MiAgent 보안모듈이 인식되지 않아 KB 전산이 열리지 않으면, Chrome/Edge로 KB에 로그인한 뒤
                [콘솔 스니펫 복사]로 셀렉터만 먼저 추출해 아래 칸에 저장해 두세요. 자동 입력은 SJ-OS 창에서 실행됩니다.
              </p>
            </>
          ) : (
            <>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void copySnippet()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#1b64da] bg-white px-2.5 py-1.5 text-[12.5px] font-bold text-[#1b64da] transition hover:bg-[#e8f3ff]"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" /> 셀렉터 추출 스니펫 복사
                </button>
              </div>
              <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[12px] leading-5 text-[#475569]">
                <li>윈도우 PC 의 <b>SJ INVEST 데스크톱 앱</b>에서만 자동 입력이 실행됩니다. (지금 보고 있는 웹/휴대폰에서는 실행 불가)</li>
                <li>PC 크롬/엣지로 KB스마트비서에 로그인 → 고객등록 화면 → <b>F12 → Console</b></li>
                <li>위 [셀렉터 추출 스니펫 복사]를 붙여넣고 Enter → 나온 JSON 이 클립보드에 복사됩니다 (개인정보 값 없음)</li>
                <li>PC 앱의 이 패널 <b>kb-selectors.json</b> 칸에 붙여넣고 [설정 저장]</li>
              </ol>
            </>
          )}

          {message ? (
            <div
              className={[
                'mt-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12.5px] font-semibold',
                message.ok
                  ? 'border-[#a7f3d0] bg-[#ecfdf5] text-[#065f46]'
                  : 'border-rose-200 bg-rose-50 text-rose-700'
              ].join(' ')}
            >
              {message.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="break-words">{message.text}</span>
            </div>
          ) : null}

          {report ? (
            <div className="mt-2 rounded-lg border border-[#e2e8f0] bg-white p-2.5">
              <div className="text-[12px] font-bold text-[#0e1e3a]">
                입력 결과 — {report.filled.length}개 칸 채움 · 최종 제출 클릭 안 함
              </div>
              {report.filled.length === 0 ? (
                <p className="mt-1 text-[12px] text-[#64748b]">채운 칸이 없습니다.</p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {report.filled.map((f, i) => (
                    <li key={`${f.key}-${i}`} className="text-[12px] text-[#334155]">
                      <span className="rounded bg-[#d1fae5] px-1.5 py-0.5 text-[11.5px] font-bold text-[#065f46]">
                        {f.keyLabel}
                      </span>{' '}
                      <span className="text-[#64748b]">←</span> “{f.label || f.tag}”{' '}
                      <span className="text-[11px] text-[#64748b]">
                        ({f.source === 'config' ? 'kb-selectors.json' : '라벨 매칭'} {report.frameCount > 1 ? `· 프레임 ${f.frame}` : ''})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {report.skipped.length > 0 ? (
                <div className="mt-1.5 text-[11.5px] text-[#64748b]">
                  건너뜀: {report.skipped.map((s, i) => `“${s.label}”(${SKIP_REASON_LABEL[s.reason] ?? s.reason})`).join(', ')}
                </div>
              ) : null}
              {report.blocked.length > 0 ? (
                <div className="mt-1 text-[11.5px] font-semibold text-[#92400e]">
                  버튼은 클릭하지 않았습니다: {report.blocked.map((b) => b.selector).join(', ')}
                </div>
              ) : null}
              {report.frameErrors.length > 0 ? (
                <div className="mt-1 text-[11.5px] text-[#be123c]">
                  일부 프레임에 주입하지 못했습니다 ({report.frameErrors.length}개) — 화면을 새로고침한 뒤 다시 시도해 주세요.
                </div>
              ) : null}
              <div className="mt-1.5 rounded-lg border border-[#fde68a] bg-[#fffbeb] px-2 py-1 text-[11.5px] font-semibold text-[#92400e]">
                ⚠ 등록·저장·제출 버튼은 자동으로 누르지 않았습니다. 고객 정보를 화면에서 확인한 뒤 직접 눌러 주세요.
              </div>
            </div>
          ) : null}

          {extractInfo && !extractInfo.ok && extractInfo.unmapped && extractInfo.unmapped.length > 0 ? (
            <div className="mt-1.5 text-[11.5px] text-[#64748b]">
              매핑 안 된 칸: {extractInfo.unmapped.slice(0, 12).map((u) => u.label || u.name || u.tag).join(', ')}
            </div>
          ) : null}

          {electron ? (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => {
                  setShowConfig((v) => !v)
                  if (!showConfig && !configText) void loadConfig()
                }}
                className="text-[12px] font-semibold text-[#1b64da] underline-offset-2 hover:underline"
              >
                {showConfig ? '고급: kb-selectors.json 닫기' : '고급: kb-selectors.json 열기·붙여넣기'}
              </button>
              {showConfig ? (
                <div className="mt-1.5">
                  <textarea
                    value={configText}
                    onChange={(e) => setConfigText(e.target.value)}
                    rows={6}
                    spellCheck={false}
                    placeholder='{"fields":{"name":["#custName"],"rrnFront":["#rrn1"],"rrnBack":["#rrn2"]}}'
                    className="w-full rounded-lg border border-[#cbd5e1] bg-white px-2 py-1.5 font-mono text-[11px] text-[#0e1e3a] outline-none focus:border-[#1b64da]"
                  />
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => void saveConfig()}
                      disabled={busy !== null}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0e1e3a] px-2.5 py-1.5 text-[12px] font-bold text-white transition hover:bg-[#1b2f57] disabled:opacity-50"
                    >
                      {busy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      설정 저장
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadConfig()}
                      disabled={busy !== null}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#475569] transition hover:bg-[#f8fafc] disabled:opacity-50"
                    >
                      현재 설정 불러오기
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
