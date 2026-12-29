import { useEffect, useState } from 'react'
import { X, Copy, Check, Loader2, MessageSquareText, Pencil } from 'lucide-react'
import { getConsultationScript, saveConsultationScript } from '@renderer/services/commercial/consultationScriptService'

/**
 * 관리 제도 설명 멘트(대본) 모달 — DB 고객이 "이게 뭐예요?"라고 물을 때, FC가 전화로
 * "가입 후 이런 관리 제도가 있다"고 설명할 멘트를 보여준다. 전 직원 열람·복사,
 * 대표/관리자(canEdit)만 수정·저장(서버 공유). UI 대비 규칙: 흰 배경 + 진한 글자 명시.
 */

interface Props {
  canEdit: boolean
  onClose: () => void
}

export default function ConsultationScriptModal({ canEdit, onClose }: Props): JSX.Element {
  const [status, setStatus] = useState<'loading' | 'ready'>('loading')
  const [content, setContent] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    const r = await getConsultationScript()
    setContent(r.content)
    setStatus('ready')
  }
  useEffect(() => {
    void load()
  }, [])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* ignore */
    }
  }

  const startEdit = (): void => {
    setDraft(content)
    setMsg(null)
    setEditing(true)
  }
  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await saveConsultationScript(draft)
    setBusy(false)
    if (!r.ok) {
      setMsg(r.error ?? '저장에 실패했습니다.')
      return
    }
    setContent(draft)
    setEditing(false)
    setMsg('저장되었습니다. 전 직원에게 반영됩니다.')
    window.setTimeout(() => setMsg(null), 2500)
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white text-[#0e1e3a] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#e2e8f0] px-4 py-3">
          <div className="flex items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a]">
            <MessageSquareText className="h-4 w-4 shrink-0 text-[#2272eb]" /> 관리 제도 설명 멘트
          </div>
          <button type="button" onClick={onClose} aria-label="닫기" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#64748b] hover:bg-[#f1f5f9]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[220px] flex-1 overflow-y-auto px-4 py-3">
          {status === 'loading' ? (
            <div className="flex h-full items-center justify-center gap-2 py-10 text-[13px] font-semibold text-[#64748b]">
              <Loader2 className="h-4 w-4 animate-spin" /> 불러오는 중…
            </div>
          ) : editing ? (
            <>
              <div className="mb-1.5 text-[13px] font-semibold text-[#64748b]">통화 중 고객에게 설명할 멘트를 적어주세요. 저장하면 전 직원이 함께 봅니다.</div>
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={14}
                className="w-full resize-y rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[15px] leading-7 text-[#0e1e3a] outline-none focus:border-[#2272eb]"
              />
            </>
          ) : (
            <div className="whitespace-pre-wrap break-words text-[15px] leading-7 text-[#0e1e3a]">{content}</div>
          )}
          {msg ? <div className="mt-2 text-[13px] font-bold text-[#1b64da]">{msg}</div> : null}
        </div>

        <div className="flex items-center gap-2 border-t border-[#e2e8f0] px-4 py-3">
          {editing ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditing(false)
                  setMsg(null)
                }}
                className="flex-1 rounded-xl border border-[#cbd5e1] py-2.5 text-[15px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
              >
                취소
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void save()}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#2272eb] py-2.5 text-[15px] font-extrabold text-white hover:bg-[#1b64da] disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} 저장 (전 직원 공유)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void copy()}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#cbd5e1] py-2.5 text-[15px] font-bold text-[#334155] hover:bg-[#eef2f8]"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />} {copied ? '복사됨' : '멘트 복사'}
              </button>
              {canEdit ? (
                <button
                  type="button"
                  onClick={startEdit}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#2272eb] py-2.5 text-[15px] font-extrabold text-white hover:bg-[#1b64da]"
                >
                  <Pencil className="h-4 w-4" /> 수정
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
