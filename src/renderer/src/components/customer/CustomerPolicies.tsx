import { useEffect, useState } from 'react'
import { FileText, ExternalLink, ShieldCheck, Loader2, FolderOpen } from 'lucide-react'
import { listPolicies, policyUrl, type PolicyDoc } from '@renderer/services/commercial/policyVaultService'

/**
 * 고객 상세 안에 '이 고객의 증권·알릴의무'를 읽기 좋게 보여준다(면책기간 알람 칸이 아니라 고객정보에서 바로).
 * - 보험사·상품·자사/기존, 가입/면책종료/갱신/완납/만기 날짜
 * - 알릴의무(면책·감액·부담보)를 담보별 칩으로
 * RLS로 FC는 자기 고객만, 총무·관리자는 전체가 보인다.
 */
type NoticeGroup = { label: string; chips: string[]; tone: 'amber' | 'sky' | 'rose' }
const CHIP_TONE: Record<NoticeGroup['tone'], string> = {
  amber: 'border-transparent bg-[#fef3c7] text-[#92400e]',
  sky: 'border-transparent bg-[#e0f2fe] text-[#075985]',
  rose: 'border-transparent bg-[#ffe4e6] text-[#be123c]'
}

function parseNotice(summary: string): { start?: string; groups: NoticeGroup[] } {
  const seg = summary.split('|').map((s) => s.trim()).filter(Boolean)
  const startSeg = seg.find((s) => s.startsWith('보장개시일'))
  const start = startSeg ? startSeg.replace('보장개시일', '').trim() : undefined
  const pick = (prefix: string): string[] => {
    const s = seg.find((x) => x.startsWith(prefix))
    if (!s) return []
    return s.slice(prefix.length).replace(/^[:：]\s*/, '').split(',').map((c) => c.trim()).filter(Boolean)
  }
  const groups: NoticeGroup[] = []
  const my = pick('면책')
  if (my.length) groups.push({ label: '면책', chips: my, tone: 'amber' })
  const ga = pick('감액')
  if (ga.length) groups.push({ label: '감액', chips: ga, tone: 'sky' })
  const bu = pick('부담보')
  if (bu.length) groups.push({ label: '부담보', chips: bu, tone: 'rose' })
  return { start, groups }
}

function MetaPill({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[13px]">
      <span className="text-[#475569]">{label}</span>
      <span className="font-medium text-[#0e1e3a]">{value}</span>
    </span>
  )
}

function PolicyBlock({ p }: { p: PolicyDoc }): JSX.Element {
  const notice = p.exemptionSummary ? parseNotice(p.exemptionSummary) : null
  const open = async (): Promise<void> => {
    const url = await policyUrl(p.filePath)
    if (url) window.open(url, '_blank', 'noopener,noreferrer')
  }
  return (
    <div className="rounded-xl bg-[#f5f8fd] p-3.5">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center text-[#64748b]">
          <FileText className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[15px] font-bold text-[#0e1e3a]">{p.insurer || '증권'}</span>
            <span className={['rounded-full px-2 py-0.5 text-[13px] font-medium', p.policyKind === 'ours' ? 'bg-indigo-50 text-indigo-700' : 'bg-[#e2e8f0] text-[#334155]'].join(' ')}>
              {p.policyKind === 'ours' ? '자사' : '기존'}
            </span>
          </div>
          {p.product ? <div className="break-keep text-[13px] text-[#475569]">{p.product}</div> : null}
        </div>
        <button
          type="button"
          onClick={() => void open()}
          className="inline-flex shrink-0 items-center gap-1 px-3 py-2 text-[13px] rounded-xl bg-[#2272eb] font-bold text-white transition hover:bg-[#1b64da]"
        >
          <ExternalLink className="h-3.5 w-3.5" /> 열기
        </button>
      </div>

      <div className="mt-2 flex flex-wrap gap-1">
        {p.policyDate ? <MetaPill label="가입" value={p.policyDate} /> : null}
        {p.exemptionEnd ? <MetaPill label="면책종료" value={p.exemptionEnd} /> : null}
        {p.renewalDate ? <MetaPill label="갱신" value={p.renewalDate} /> : null}
        {p.paidupDate ? <MetaPill label="완납" value={p.paidupDate} /> : null}
        {p.maturityDate ? <MetaPill label="만기" value={p.maturityDate} /> : null}
      </div>

      {notice ? (
        <div className="mt-3 rounded-lg bg-white p-3">
          <div className="mb-2 flex items-center gap-1 text-[13px] font-bold text-[#0e1e3a]">
            <ShieldCheck className="h-3.5 w-3.5" /> 알릴의무
          </div>
          <div className="space-y-1.5">
            {notice.start ? (
              <div className="flex items-center gap-1.5 text-[13px]">
                <span className="w-14 shrink-0 text-[13px] text-[#475569]">보장개시</span>
                <span className="font-medium text-[#0e1e3a]">{notice.start}</span>
              </div>
            ) : null}
            {notice.groups.map((g) => (
              <div key={g.label} className="flex items-start gap-1.5">
                <span className="mt-0.5 w-14 shrink-0 text-[13px] text-[#475569]">{g.label}</span>
                <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                  {g.chips.map((c, i) => (
                    <span key={`${g.label}-${i}`} className={['rounded-md border px-2 py-0.5 text-[13px] font-medium', CHIP_TONE[g.tone]].join(' ')}>
                      {c}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export default function CustomerPolicies({ customerId }: { customerId: string }): JSX.Element {
  const [items, setItems] = useState<PolicyDoc[] | null>(null)

  useEffect(() => {
    let alive = true
    void listPolicies({ customerId }).then((r) => {
      if (alive) setItems(r)
    })
    return () => {
      alive = false
    }
  }, [customerId])

  return (
    <div className="mt-3">
      <div className="mb-1.5 flex items-center gap-1 text-[13px] text-[#475569]">
        <FolderOpen className="h-4 w-4" /> 증권 {items ? `${items.length}건` : ''}
      </div>
      {items === null ? (
        <div className="flex items-center gap-2 py-2 text-[15px] text-[#475569]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> 불러오는 중…
        </div>
      ) : items.length === 0 ? (
        <p className="text-[15px] text-[#475569]">등록된 증권이 없습니다. (총무가 올리면 여기에 표시됩니다.)</p>
      ) : (
        <div className="space-y-2">
          {items.map((p) => (
            <PolicyBlock key={p.id} p={p} />
          ))}
        </div>
      )}
    </div>
  )
}
