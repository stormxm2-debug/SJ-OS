import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowRight, FolderOpen, Search, UserRound, X } from 'lucide-react'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { parseRrn } from '@renderer/services/commercial/customerValidation'
import { getHubCustomer, setHubCustomer, subscribeHubCustomer } from '@renderer/services/insurance-hub/insuranceHubStore'
import { useProposalFiles } from '@renderer/services/commercial/proposalWorkspaceStore'
import type { CustomerRecord } from '@shared/commercial/models'

/**
 * 보장·심사 허브 공용 조각.
 *
 * 1) CoverageNextSteps — 결과 하단 "다음 단계" CTA 바. 각 화면이 자기 다음 화면으로
 *    넘기는 버튼(설계 요청서 프리필 · AI 사전심사 · 제안서 비교 등)을 나열한다.
 * 2) HubCustomerChip — insuranceHubStore의 "작업 고객" 칩(3화면 상단 공통). 허브에서 고른
 *    고객이 도구를 옮겨 다녀도 유지된다. 이름·나이·병력 여부만 보여주고 해제할 수 있다.
 * 3) ProposalWorkspaceLoader — 다른 화면에서 이미 올린 제안서 PDF를 다시 올리지 않고
 *    불러오는 버튼(메모리 전용 proposalWorkspaceStore 구독).
 */

export interface CoverageNextStep {
  label: string
  onClick: () => void
  icon?: ReactNode
  /** 파란 강조 버튼 */
  primary?: boolean
  disabled?: boolean
  title?: string
  testId?: string
}

export default function CoverageNextSteps({
  steps,
  note,
  title = '다음 단계'
}: {
  steps: CoverageNextStep[]
  note?: string
  title?: string
}): JSX.Element {
  return (
    <div className="rounded-[22px] border border-[#cfe3ff] bg-[#f5f9ff] p-3 text-[#0e1e3a]" data-testid="coverage-next-steps">
      <div className="px-1 pb-2 text-[12px] font-extrabold tracking-wide text-[#1b64da]">{title}</div>
      <div className="flex flex-wrap gap-2">
        {steps.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={s.onClick}
            disabled={s.disabled}
            title={s.title}
            data-testid={s.testId}
            className={[
              'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-[13px] font-extrabold transition disabled:cursor-not-allowed disabled:opacity-45',
              s.primary
                ? 'bg-[#2272eb] text-white hover:brightness-110'
                : 'border border-[#cbd5e1] bg-white text-[#1b64da] hover:border-[#2272eb] hover:bg-[#e8f3ff]'
            ].join(' ')}
          >
            {s.icon}
            {s.label}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ))}
      </div>
      {note ? <p className="mt-2 px-1 text-[11.5px] font-medium text-[#64748b]">{note}</p> : null}
    </div>
  )
}

/** 3화면 상단 공통 "작업 고객" 칩 — insuranceHubStore와 양방향. */
export function HubCustomerChip(): JSX.Element {
  const customer = useSyncExternalStore(subscribeHubCustomer, getHubCustomer, getHubCustomer)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const loadedRef = useRef(false)
  const rrn = parseRrn(customer?.rrn)

  const openPicker = (): void => {
    setOpen(true)
    if (!loadedRef.current) {
      loadedRef.current = true
      void listCustomers({ mineOnly: true }).then((r) => {
        if (r.ok) setCustomers(r.customers)
      })
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim()
    if (!q) return customers.slice(0, 8)
    return customers.filter((c) => c.name.includes(q) || (c.phone ?? '').includes(q)).slice(0, 8)
  }, [customers, query])

  return (
    <div className="relative inline-flex items-center" data-testid="hub-customer-chip">
      {customer ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#c7d7f5] bg-[#e8f3ff] py-1 pl-1.5 pr-2 text-[11.5px] font-bold text-[#1b64da]">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#2272eb] text-[10px] font-bold text-white">
            {customer.name.slice(0, 1)}
          </span>
          <span className="font-semibold text-[#64748b]">작업 고객</span>
          <span>{customer.name}</span>
          {rrn ? (
            <span className="font-semibold text-[#64748b]">
              {rrn.age}세 {rrn.gender}
            </span>
          ) : null}
          {customer.medicalHistory ? <span className="font-semibold text-[#64748b]">· 병력</span> : null}
          <button
            type="button"
            onClick={() => setHubCustomer(null)}
            className="rounded p-0.5 text-[#64748b] transition hover:text-rose-600"
            aria-label="작업 고객 연결 해제"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : open ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#c7d7f5] bg-white px-2.5 py-1">
          <Search className="h-3 w-3 shrink-0 text-[#64748b]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="고객 이름/전화 검색"
            className="w-28 bg-transparent text-[11.5px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] sm:w-36"
          />
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              setQuery('')
            }}
            className="text-[#64748b] hover:text-[#0e1e3a]"
            aria-label="작업 고객 검색 닫기"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={openPicker}
          className="inline-flex items-center gap-1 rounded-full border border-[#cbd5e1] bg-white px-2.5 py-1 text-[11.5px] font-bold text-[#475569] transition hover:border-[#2272eb] hover:text-[#1b64da]"
          title="작업 고객을 고르면 보장분석표·제안서 담보 합산·최저가 복합설계·인수 가이드로 이동해도 유지됩니다"
        >
          <UserRound className="h-3 w-3" /> 작업 고객 고르기
        </button>
      )}

      {open && !customer && filtered.length > 0 ? (
        <div className="absolute left-0 top-full z-30 mt-1 w-60 overflow-hidden rounded-xl border border-[#e2e8f0] bg-white py-1 shadow-lg">
          {filtered.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setHubCustomer(c)
                setOpen(false)
                setQuery('')
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[#e8f3ff]"
            >
              <UserRound className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
              <span className="truncate text-[12px] font-semibold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
              {c.phone ? <span className="ml-auto shrink-0 text-[10.5px] text-[#64748b]">{c.phone}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 다른 화면에서 이미 올린 제안서 PDF 불러오기 버튼(공용 저장소에 있을 때만 보인다). */
export function ProposalWorkspaceLoader({
  onLoad,
  className
}: {
  onLoad: (files: File[]) => void
  className?: string
}): JSX.Element | null {
  const files = useProposalFiles()
  if (files.length === 0) return null
  return (
    <div
      className={[
        'flex flex-wrap items-center gap-2 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3 py-2 text-[12px] text-[#334155]',
        className ?? ''
      ].join(' ')}
      data-testid="proposal-workspace-loader"
    >
      <FolderOpen className="h-4 w-4 shrink-0 text-[#2272eb]" />
      <span className="font-semibold">앞서 올린 제안서 {files.length}건을 다시 올리지 않고 바로 쓸 수 있어요.</span>
      <button
        type="button"
        onClick={() => onLoad(files.map((f) => f.file))}
        className="inline-flex items-center gap-1 rounded-lg bg-[#2272eb] px-2.5 py-1.5 text-[12px] font-bold text-white transition hover:brightness-110"
      >
        올린 제안서 {files.length}건 불러오기
      </button>
    </div>
  )
}
