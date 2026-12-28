import { useRef, useState } from 'react'
import { X, Copy, Check, MapPin, Loader2, Search } from 'lucide-react'

/**
 * 주소 검색 모달 — 통화하며 고객 주소를 정확히 찾을 때 쓴다.
 *
 * OpenStreetMap Nominatim(무료·키 불필요)을 쓴다. 앱 CSP(script-src 'self')상 외부 위젯
 * 스크립트는 못 쓰므로, connect-src 에 이미 허용된 nominatim.openstreetmap.org 로 직접
 * 검색한다(출근 GPS 역지오코딩과 같은 서비스). 고른 주소는 크게 보여주고 [복사] 하거나,
 * onPick 이 있으면 [이 주소 쓰기]로 수정칸에 바로 넣는다.
 *
 * UI 대비 규칙: 흰 배경 위 글자색을 명시(text-[#0e1e3a] 등). slate 유틸 사용 금지.
 */

interface NominatimAddress {
  house_number?: string
  road?: string
  neighbourhood?: string
  quarter?: string
  suburb?: string
  borough?: string
  city_district?: string
  town?: string
  village?: string
  city?: string
  county?: string
  province?: string
  state?: string
  postcode?: string
}
interface NominatimResult {
  place_id: number
  display_name: string
  name?: string
  address?: NominatimAddress
}

/** 주소 부위를 한국식(큰 단위→작은 단위)으로 합친다. 출근 역지오코딩과 같은 규칙. */
function composeKoreanAddress(a: NominatimAddress): string {
  const parts = [
    a.province ?? a.state ?? a.city,
    a.city && (a.province || a.state) ? a.city : undefined,
    a.county,
    a.city_district ?? a.borough,
    a.town ?? a.village,
    a.suburb ?? a.neighbourhood ?? a.quarter,
    a.road,
    a.house_number
  ].filter((v, i, arr): v is string => Boolean(v) && arr.indexOf(v) === i)
  return parts.join(' ').trim()
}

export interface PickedAddress {
  /** 한국식으로 정리한 주소(큰→작은 단위) */
  road: string
  /** OSM 원문 전체 주소(참고용) */
  jibun: string
  /** 우편번호(있으면) */
  zonecode: string
  /** 건물/장소명(있으면) */
  building?: string
}

/** 수정칸에 넣을 최종 문자열(정리 주소 + 건물명). */
export function formatPickedAddress(a: PickedAddress): string {
  return a.building ? `${a.road} (${a.building})` : a.road
}

interface Props {
  onClose: () => void
  /** 있으면 [이 주소 쓰기] 버튼 노출 — 선택 주소를 수정칸에 넣는다. 없으면 복사만. */
  onPick?: (addr: PickedAddress) => void
}

export default function AddressSearchModal({ onClose, onPick }: Props): JSX.Element {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [results, setResults] = useState<NominatimResult[]>([])
  const [picked, setPicked] = useState<PickedAddress | null>(null)
  const [copied, setCopied] = useState(false)
  const inFlight = useRef<AbortController | null>(null)

  const toPicked = (r: NominatimResult): PickedAddress => {
    const a = r.address ?? {}
    const road = composeKoreanAddress(a) || r.display_name
    return { road, jibun: r.display_name, zonecode: a.postcode ?? '', building: r.name && r.name !== a.road ? r.name : undefined }
  }

  const search = async (): Promise<void> => {
    const q = query.trim()
    if (!q) return
    inFlight.current?.abort()
    const controller = new AbortController()
    inFlight.current = controller
    const timer = window.setTimeout(() => controller.abort(), 8000)
    setStatus('loading')
    setPicked(null)
    try {
      const url =
        'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&accept-language=ko&countrycodes=kr&limit=8&q=' +
        encodeURIComponent(q)
      const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
      if (!res.ok) {
        setStatus('error')
        return
      }
      const j = (await res.json()) as NominatimResult[]
      setResults(Array.isArray(j) ? j : [])
      setStatus('done')
    } catch {
      if (!controller.signal.aborted) setStatus('error')
    } finally {
      window.clearTimeout(timer)
    }
  }

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* 클립보드 불가 — 무시 */
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white text-[#0e1e3a] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#e2e8f0] px-4 py-3">
          <div className="flex items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a]">
            <Search className="h-4 w-4 shrink-0 text-[#2272eb]" /> 주소 검색
          </div>
          <button type="button" onClick={onClose} aria-label="닫기" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#64748b] hover:bg-[#f1f5f9]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 검색창 */}
        <div className="border-b border-[#e2e8f0] px-4 py-3">
          <div className="flex gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void search()
              }}
              autoFocus
              placeholder="도로명·동·건물명 등 (예: 목포시 수문로 20번길)"
              className="min-w-0 flex-1 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[16px] text-[#0e1e3a] outline-none placeholder:text-[#64748b] focus:border-[#2272eb]"
            />
            <button
              type="button"
              onClick={() => void search()}
              disabled={!query.trim() || status === 'loading'}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[15px] font-extrabold text-white hover:bg-[#1b64da] disabled:opacity-50"
            >
              {status === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} 검색
            </button>
          </div>
          <div className="mt-1.5 text-[13px] font-semibold text-[#64748b]">통화하며 주소를 입력해 찾으세요. (OpenStreetMap 기반)</div>
        </div>

        {/* 고른 주소 — 크게 + 복사/쓰기 */}
        {picked ? (
          <div className="border-b border-[#e2e8f0] bg-[#f8fafc] px-4 py-3">
            <div className="flex items-start gap-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#2272eb]" />
              <div className="min-w-0 flex-1">
                <div className="break-words text-[15px] font-extrabold leading-6 text-[#0e1e3a]">{formatPickedAddress(picked)}</div>
                {picked.zonecode ? <div className="mt-0.5 text-[13px] font-semibold text-[#64748b]">우편번호 · {picked.zonecode}</div> : null}
              </div>
            </div>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => void copy(formatPickedAddress(picked))}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#cbd5e1] py-2.5 text-[13px] font-bold text-[#334155] hover:bg-[#eef2f8]"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />} {copied ? '복사됨' : '주소 복사'}
              </button>
              {onPick ? (
                <button
                  type="button"
                  onClick={() => {
                    onPick(picked)
                    onClose()
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#2272eb] py-2.5 text-[13px] font-extrabold text-white hover:bg-[#1b64da]"
                >
                  이 주소 쓰기
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* 결과 목록 */}
        <div className="min-h-[200px] flex-1 overflow-y-auto px-3 py-2">
          {status === 'idle' ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-[13px] font-semibold text-[#64748b]">
              찾을 주소를 입력하고 [검색]을 누르세요.
            </div>
          ) : null}
          {status === 'loading' ? (
            <div className="flex h-full items-center justify-center gap-2 text-[13px] font-semibold text-[#64748b]">
              <Loader2 className="h-4 w-4 animate-spin" /> 검색 중…
            </div>
          ) : null}
          {status === 'error' ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
              <div className="text-[13px] font-bold text-[#0e1e3a]">주소 검색에 실패했습니다.</div>
              <div className="text-[13px] font-semibold text-[#64748b]">인터넷 연결을 확인하고 다시 시도해 주세요.</div>
            </div>
          ) : null}
          {status === 'done' && results.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
              <div className="text-[13px] font-bold text-[#0e1e3a]">검색 결과가 없습니다.</div>
              <div className="text-[13px] font-semibold text-[#64748b]">도로명·동 이름 등으로 더 간단히 입력해 보세요.</div>
            </div>
          ) : null}
          {status === 'done' && results.length > 0 ? (
            <ul className="space-y-1">
              {results.map((r) => {
                const pk = toPicked(r)
                return (
                  <li key={r.place_id}>
                    <button
                      type="button"
                      onClick={() => {
                        setPicked(pk)
                        setCopied(false)
                      }}
                      className="flex w-full items-start gap-2 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-left hover:border-[#2272eb]/50 hover:bg-[#e8f3ff]"
                    >
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#64748b]" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-[15px] font-bold leading-5 text-[#0e1e3a]">{formatPickedAddress(pk)}</span>
                        <span className="mt-0.5 block break-words text-[13px] font-medium leading-4 text-[#64748b]">{r.display_name}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  )
}
