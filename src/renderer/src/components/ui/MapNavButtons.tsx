import { useEffect, useRef, useState } from 'react'
import { Navigation, Settings2 } from 'lucide-react'
import { MAP_NAVS, shownMapNavs, toggleMapNav, useCheckedMapNavs, type MapNavId } from './mapNavPrefs'

/**
 * 주소/장소 → 네비 바로 연결 (카카오맵 · 카카오내비 · 티맵 · 네이버지도).
 *
 * - 카카오맵/네이버지도: 웹 유니버설 링크 — 폰에서는 설치된 앱으로 이어지고, PC에서는 웹 지도.
 * - 카카오내비: 카카오맵 앱 스킴(kakaomap://)으로 지도를 띄워 '길찾기→카카오내비 안내'로 연결.
 * - 티맵: 웹 버전이 없어 앱 스킴(tmap://) 사용 — 폰에 티맵이 설치된 경우에만 열린다.
 * (카카오내비·티맵의 '실시간 턴바이턴'은 앱이 주소를 좌표로 변환한 뒤 [안내시작]을 누르면 시작됩니다.)
 *
 * large: 고객관리용 큰 버튼 — 색은 같고 글씨 13px, 화살표 없이 폰 한 줄에 네 개가 들어간다.
 *
 * fill: 카드 폭에 맞춰 한 줄로 꽉 채운다 (large와 함께 쓴다).
 *
 * '알림·지도 설정'에서 지도를 체크하면 그 지도만 보인다 (mapNavPrefs).
 *
 * 끝의 ⚙ 버튼(2027-01-01 대표 지시): 체크한 지도만 늘 보이고, 나머지 지도는 ⚙ 안에 넣는다.
 * ⚙ 를 누르면 나머지 지도로 바로 열 수 있고, '항상 보이기'를 그 자리에서 켜고 끌 수 있다
 * (설정 화면까지 가지 않아도 PC·폰 각각 한 번에 고를 수 있게 — 저장은 기기별).
 *
 * 일정 카드·고객정보·DB배정이 공유하는 컴포넌트 — 지도 추가/변경은 여기 한 곳만 수정.
 */
function mapHref(id: MapNavId, enc: string): string {
  if (id === 'kakaomap') return `https://map.kakao.com/link/search/${enc}`
  if (id === 'kakaonavi') return `kakaomap://search?q=${enc}`
  if (id === 'tmap') return `tmap://search?name=${enc}`
  return `https://map.naver.com/p/search/${enc}`
}
const MAP_STYLE: Record<MapNavId, string> = {
  kakaomap: 'bg-[#FEE500] text-[#3C1E1E] hover:brightness-95',
  kakaonavi: 'bg-[#2B2B2B] text-[#FEE500] hover:brightness-110',
  tmap: 'bg-[#e0f2fe] text-[#075985] hover:brightness-95',
  navermap: 'bg-[#02A04A] text-white hover:brightness-95'
}
/** 웹 지도(카카오맵·네이버지도)는 새 탭, 앱 스킴(카카오내비·티맵)은 그대로 */
const isWeb = (id: MapNavId): boolean => id === 'kakaomap' || id === 'navermap'

export default function MapNavButtons({
  location,
  large = false,
  fill = false,
  popoverRight = false
}: {
  location: string
  large?: boolean
  fill?: boolean
  /** ⚙ 목록을 오른쪽 끝에 맞춰 연다 — 버튼이 화면 오른쪽에 붙어 있을 때 */
  popoverRight?: boolean
}): JSX.Element {
  const checked = useCheckedMapNavs()
  const shown = shownMapNavs(checked)
  const enc = encodeURIComponent(location)
  const size = large ? `h-9 whitespace-nowrap rounded-lg text-[13px] ${fill ? 'flex-auto justify-center px-1' : 'px-2.5'}` : 'rounded-full px-2.5 py-1 text-[10px]'
  const icon = large ? null : <Navigation className="h-3 w-3" />
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | TouchEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('touchstart', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('touchstart', close)
    }
  }, [open])
  return (
    <span ref={boxRef} className={`relative ${fill ? 'flex w-full' : 'inline-flex flex-wrap'} items-center ${large && !fill ? 'gap-1.5' : 'gap-1'}`}>
      {MAP_NAVS.filter((m) => shown.includes(m.id)).map((m) => (
        <a
          key={m.id}
          href={mapHref(m.id, enc)}
          {...(isWeb(m.id) ? { target: '_blank', rel: 'noreferrer' } : {})}
          className={`inline-flex items-center gap-1 font-bold transition ${MAP_STYLE[m.id]} ${size}`}
        >
          {icon} {m.label}
        </a>
      ))}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="다른 지도 · 지도 버튼 고르기"
        aria-expanded={open}
        title="다른 지도 · 지도 버튼 고르기"
        className={`inline-flex shrink-0 items-center justify-center border border-[#e2e8f0] bg-white text-[#64748b] transition hover:text-[#0e1e3a] ${
          large ? 'h-9 w-9 rounded-lg' : 'h-6 w-6 rounded-full'
        }`}
      >
        <Settings2 className={large ? 'h-4 w-4' : 'h-3 w-3'} />
      </button>
      {open ? (
        <span className={`absolute ${popoverRight ? 'right-0' : 'left-0'} top-full z-30 mt-1 block w-60 rounded-2xl border border-[#e2e8f0] bg-white p-2 text-[#0e1e3a] shadow-lg`}>
          <span className="block px-1.5 pb-1.5 pt-0.5 text-[12px] font-bold text-[#64748b]">지도 열기 · 늘 보일 지도 체크</span>
          {MAP_NAVS.map((m) => {
            const on = checked.includes(m.id)
            return (
              <span key={m.id} className="flex items-center gap-2 rounded-xl px-1.5 py-1.5 hover:bg-[#f8fafc]">
                <a
                  href={mapHref(m.id, enc)}
                  {...(isWeb(m.id) ? { target: '_blank', rel: 'noreferrer' } : {})}
                  onClick={() => setOpen(false)}
                  className={`inline-flex h-8 flex-1 items-center justify-center rounded-lg text-[13px] font-bold ${MAP_STYLE[m.id]}`}
                >
                  {m.label}
                </a>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[12px] font-semibold text-[#475569]">
                  <input type="checkbox" checked={on} onChange={() => toggleMapNav(m.id)} className="h-4 w-4 accent-[#2272eb]" />
                  항상
                </label>
              </span>
            )
          })}
          <span className="block px-1.5 pt-1 text-[11px] leading-snug text-[#64748b]">
            {checked.length ? '체크한 지도만 주소 옆에 늘 보여요.' : '체크한 지도가 없어 네 개가 모두 보여요.'} 이 기기에만 저장돼요.
          </span>
        </span>
      ) : null}
    </span>
  )
}
