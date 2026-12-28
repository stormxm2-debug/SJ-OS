import { ExternalLink, FileText, MessageSquareText, HeartPulse } from 'lucide-react'
import type { ConsultationWithCustomer } from '@renderer/services/commercial/supabaseConsultationAdapter'
import type { CustomerHealthItem } from '@renderer/services/commercial/customerTimelineService'
import { signedUrlsFor } from '@renderer/services/commercial/customerFilesStorage'
import {
  CONSULTATION_CHANNEL_LABEL,
  CONSULTATION_STATUS_LABEL,
  CONSULTATION_TYPE_LABEL
} from '@renderer/services/commercial/consultationValidation'

/**
 * 고객 상세 창의 상담·증권·건강기록 탭 내용 (읽기 전용).
 * 새로 쓰기·올리기는 각 화면에서 — 하단 [… 화면으로] 버튼으로 이동한다.
 */

function fmtDate(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('ko-KR')
}

function Empty({ text }: { text: string }): JSX.Element {
  return <p className="rounded-xl bg-[#f5f8fd] px-3 py-6 text-center text-[15px] text-[#475569]">{text}</p>
}

function GoButton({ label, onClick }: { label: string; onClick: () => void }): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-2 inline-flex w-full items-center justify-center gap-1 rounded-xl bg-[#e8f3ff] px-3 py-3 text-[15px] font-bold text-[#1b64da] transition hover:bg-[#d6e9ff]"
    >
      {label} <ExternalLink className="h-3.5 w-3.5" />
    </button>
  )
}

export function ConsultationPanel({ items, onGo }: { items: ConsultationWithCustomer[]; onGo: () => void }): JSX.Element {
  return (
    <div className="space-y-2">
      {items.length === 0 ? (
        <Empty text="상담기록이 없습니다." />
      ) : (
        items.map((c) => (
          <div key={c.id} className="rounded-xl bg-[#f5f8fd] px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <MessageSquareText className="h-3.5 w-3.5 text-[#64748b]" />
              <span className="font-bold text-[#0e1e3a]">{CONSULTATION_TYPE_LABEL[c.consultationType] ?? c.consultationType}</span>
              {c.channel ? <span className="text-[#475569]">· {CONSULTATION_CHANNEL_LABEL[c.channel]}</span> : null}
              <span className="text-[#475569]">· {CONSULTATION_STATUS_LABEL[c.status] ?? c.status}</span>
              <span className="ml-auto text-[#475569]">{fmtDate(c.scheduledAt ?? c.completedAt ?? c.createdAt)}</span>
            </div>
            {c.summary ? <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-6 text-[#334155]">{c.summary}</p> : null}
            {c.nextAction ? <p className="mt-1 text-[13px] font-bold text-[#92400e]">다음: {c.nextAction}</p> : null}
            {c.staffName ? <p className="mt-0.5 text-[13px] text-[#475569]">{c.staffName}</p> : null}
          </div>
        ))
      )}
      <GoButton label="상담기록 화면에서 새로 쓰기" onClick={onGo} />
    </div>
  )
}

export function HealthPanel({ items, onGo }: { items: CustomerHealthItem[]; onGo: () => void }): JSX.Element {
  const openFiles = async (h: CustomerHealthItem): Promise<void> => {
    const urls = await signedUrlsFor(h.files)
    for (const f of h.files) {
      const u = urls.get(f.path)
      if (u) window.open(u, '_blank', 'noopener')
    }
  }
  return (
    <div className="space-y-2">
      {items.length === 0 ? (
        <Empty text="건강기록 조회·올린 자료가 없습니다." />
      ) : (
        items.map((h) => (
          <div key={h.id} className="rounded-xl bg-[#f5f8fd] px-3.5 py-3">
            <div className="flex items-center gap-1.5 text-[15px]">
              <HeartPulse className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
              <span className="min-w-0 flex-1 truncate font-bold text-[#0e1e3a]">{h.title}</span>
              <span className="shrink-0 text-[13px] text-[#475569]">{fmtDate(h.createdAt)}</span>
            </div>
            <div className="mt-0.5 text-[13px] text-[#475569]">
              {h.status}
              {h.memo ? ` · ${h.memo}` : ''}
            </div>
            {h.files.length > 0 ? (
              <button
                type="button"
                onClick={() => void openFiles(h)}
                className="mt-1.5 inline-flex items-center gap-1 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[13px] font-medium text-[#334155]"
              >
                <FileText className="h-3.5 w-3.5" /> 파일 {h.files.length}개 열기
              </button>
            ) : null}
          </div>
        ))
      )}
      <GoButton label="건강기록 조회 화면으로" onClick={onGo} />
    </div>
  )
}
