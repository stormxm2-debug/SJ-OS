import { Navigation } from 'lucide-react'
import { shownMapNavs, useCheckedMapNavs } from './mapNavPrefs'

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
 * 일정 카드·고객정보·DB배정이 공유하는 컴포넌트 — 지도 추가/변경은 여기 한 곳만 수정.
 */
export default function MapNavButtons({ location, large = false, fill = false }: { location: string; large?: boolean; fill?: boolean }): JSX.Element {
  const shown = shownMapNavs(useCheckedMapNavs())
  const enc = encodeURIComponent(location)
  const size = large ? `h-9 whitespace-nowrap rounded-lg text-[13px] ${fill ? 'flex-auto justify-center px-1' : 'px-2.5'}` : 'rounded-full px-2.5 py-1 text-[10px]'
  const icon = large ? null : <Navigation className="h-3 w-3" />
  return (
    <span className={`${fill ? 'flex w-full' : 'inline-flex flex-wrap'} items-center ${large && !fill ? 'gap-1.5' : 'gap-1'}`}>
      {shown.includes('kakaomap') ? (
        <a
          href={`https://map.kakao.com/link/search/${enc}`}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex items-center gap-1 bg-[#FEE500] font-bold text-[#3C1E1E] transition hover:brightness-95 ${size}`}
        >
          {icon} 카카오맵
        </a>
      ) : null}
      {shown.includes('kakaonavi') ? (
        <a
          href={`kakaomap://search?q=${enc}`}
          className={`inline-flex items-center gap-1 bg-[#2B2B2B] font-bold text-[#FEE500] transition hover:brightness-110 ${size}`}
        >
          {icon} 카카오내비
        </a>
      ) : null}
      {shown.includes('tmap') ? (
        <a
          href={`tmap://search?name=${enc}`}
          className={`inline-flex items-center gap-1 bg-sky-50 font-bold text-sky-700 transition hover:bg-[#e0f2fe] ${size}`}
        >
          {icon} 티맵
        </a>
      ) : null}
      {shown.includes('navermap') ? (
        <a
          href={`https://map.naver.com/p/search/${enc}`}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex items-center gap-1 bg-[#02A04A] font-bold text-white transition hover:brightness-95 ${size}`}
        >
          {icon} 네이버지도
        </a>
      ) : null}
    </span>
  )
}
