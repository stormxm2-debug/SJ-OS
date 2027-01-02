import { Fragment, useEffect, useState, type CSSProperties } from 'react'
import { Lock } from 'lucide-react'
import type { UserRole } from '@renderer/navigation/roleAccess'
import type { AppMode } from '@renderer/navigation/AppModeContext'
import type { View } from '@renderer/navigation/types'
import {
  ADMIN_ONLY_NOTE,
  FAV_NOTE,
  HOME_TILE_PALETTE,
  badgeForTile,
  buildHomeSections,
  buildHomeSummary,
  formatHomeDate,
  type HomeCounts,
  type HomeSectionId,
  type HomeSectionTone,
  type ResolvedHomeSection,
  type ResolvedHomeTile
} from './homeGrid'

/**
 * SJ-OS 홈 A안 — 토스 스타일 6색 컬러 아이콘 · 꽉 찬 1:1 정사각형 타일 · 실시간 숫자 배지.
 * (시안: downloads/sjos-home-mockups/A-square-toss.png · 2027-01-02 대표 승인)
 *
 * 표현 전용 컴포넌트 — 권한 필터·배지 건수·이동 규칙은 밖에서 받는다.
 *  - StaffMvpDashboard (variant="pc") · MobileHome (variant="mobile") 가 홈에 마운트한다.
 *  - 색: 바탕 #f2f4f6 · 카드/타일 순백 #ffffff + #e5e8eb (관리·경영 카드도 순백)
 *        타일 아이콘 칩 = 연한 틴트 + 선명한 토스 6색 아이콘 (homeGrid.HOME_TILE_PALETTE)
 *        ① 자주 쓰는 메뉴 = #f4f9ff 틴트 + #3182f6 칩(흰 아이콘) 그대로 · ② 관리·경영 = 대표 전용
 *  - 배지: #f04452 원 · 흰 볼드 숫자 · ring-2 ring-white · 0건이면 렌더하지 않음.
 */

export interface MonocleanHomeGridProps {
  variant: 'pc' | 'mobile'
  role: UserRole
  mode: AppMode
  counts: HomeCounts | null
  onOpenTile: (tile: ResolvedHomeTile) => void
  onOpenView: (view: View) => void
  /** 스크린샷·검증용 고정 시각. 없으면 현재 시각(1분마다 갱신). */
  now?: Date
}

type Band = 'top' | 'c8' | 'c9' | 'mob'

// Tailwind 가 소스에서 리터럴로 읽을 수 있게 열 개수별 클래스를 모두 적어 둔다.
const COLS_BASE: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
  5: 'grid-cols-5',
  6: 'grid-cols-6'
}
const COLS_MD: Record<number, string> = {
  3: 'md:grid-cols-3',
  4: 'md:grid-cols-4',
  5: 'md:grid-cols-5',
  6: 'md:grid-cols-6',
  7: 'md:grid-cols-7',
  8: 'md:grid-cols-8',
  9: 'md:grid-cols-9'
}
const COLS_XL: Record<number, string> = {
  4: 'xl:grid-cols-4',
  5: 'xl:grid-cols-5',
  6: 'xl:grid-cols-6',
  7: 'xl:grid-cols-7',
  8: 'xl:grid-cols-8',
  9: 'xl:grid-cols-9'
}

/** PC 그리드 열 수 — 시안: 자주4+홈7 나란히 / 고객 8 / 영업 9 / 관리 8 (중간 화면은 축소). */
function pcGridCols(id: HomeSectionId, n: number): string {
  if (id === 'fav') return COLS_BASE[Math.max(1, Math.min(4, n))]
  const base = COLS_BASE[Math.max(2, Math.min(4, n))]
  if (id === 'home') {
    // 홈·일정: 넓은 화면(xl)에서만 자주 쓰는 메뉴 옆 7열 — 그 아래 폭에선 4열로 접힌다
    return [base, COLS_XL[Math.max(4, Math.min(7, n))]].join(' ')
  }
  const mdCap = id === 'cust' ? 6 : 6
  const xlCap = id === 'cust' ? 8 : id === 'sales' ? 9 : 8
  return [base, COLS_MD[Math.max(4, Math.min(mdCap, n))], COLS_XL[Math.max(4, Math.min(xlCap, n))]].join(' ')
}

function bandFor(id: HomeSectionId): Band {
  if (id === 'fav' || id === 'home') return 'top'
  if (id === 'sales') return 'c9'
  return 'c8'
}

function cardCls(tone: HomeSectionTone, pc: boolean): string {
  const shell = pc ? 'rounded-[16px] border px-1.5 pb-2 pt-[7px]' : 'rounded-[15px] border px-2 pb-2 pt-[7px]'
  const skin =
    tone === 'fav'
      ? 'border-[rgba(49,130,246,0.34)] bg-[#f4f9ff] shadow-[0_1px_2px_rgba(49,130,246,0.06),0_10px_22px_-14px_rgba(49,130,246,0.34)]'
      : tone === 'admin'
        ? 'border-[#e5e8eb] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
        : 'border-[#e5e8eb] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
  return [shell, skin].join(' ')
}

function SectionHead({ section, pc }: { section: ResolvedHomeSection; pc: boolean }): JSX.Element {
  const Icon = section.icon
  const tone = section.tone
  const chipTone =
    tone === 'fav' ? 'bg-[#3182f6] text-white' : tone === 'admin' ? 'bg-[#191f28] text-white' : 'bg-[#f2f4f6] text-[#191f28]'
  const countTone =
    tone === 'fav'
      ? 'bg-[#e8f3ff] text-[#3182f6]'
      : tone === 'admin'
        ? 'bg-[#e5e8eb] text-[#191f28]'
        : 'bg-[#f2f4f6] text-[#6b7684]'
  return (
    <div className={pc ? 'mb-[5px] flex h-5 items-center gap-1.5 px-0.5' : 'mb-[5px] flex h-[18px] items-center gap-[5px] px-0.5'}>
      <span
        className={[
          pc ? 'h-[21px] w-[21px] rounded-[6px]' : 'h-[18px] w-[18px] rounded-[5px]',
          'flex shrink-0 items-center justify-center',
          chipTone
        ].join(' ')}
      >
        <Icon className={pc ? 'h-[13px] w-[13px]' : 'h-[11px] w-[11px]'} strokeWidth={2.2} />
      </span>
      <span className={pc ? 'text-[13px] font-extrabold tracking-[-0.02em] text-[#191f28]' : 'text-[11.4px] font-extrabold tracking-[-0.02em] text-[#191f28]'}>
        {section.title}
      </span>
      <span
        className={[
          pc ? 'rounded-full px-[7px] py-px text-[10.5px]' : 'rounded-full px-[5px] py-px text-[8.6px]',
          'font-bold leading-[1.35]',
          countTone
        ].join(' ')}
      >
        {section.tiles.length}
      </span>
      <span className="ml-1 h-px min-w-[6px] flex-1 bg-gradient-to-r from-[#e5e8eb] to-transparent" />
      {section.id === 'fav' ? (
        <span
          className={
            pc
              ? 'shrink-0 rounded-full bg-[#e8f3ff] px-2 py-px text-[10.2px] font-bold text-[#3182f6]'
              : 'shrink-0 rounded-full bg-[#e8f3ff] px-1.5 py-px text-[8.6px] font-bold text-[#3182f6]'
          }
        >
          {FAV_NOTE}
        </span>
      ) : null}
    </div>
  )
}

function AdminDivider({ pc }: { pc: boolean }): JSX.Element {
  return (
    <div className={pc ? 'flex items-center gap-2' : 'flex items-center gap-1.5'}>
      <span className="h-px flex-1 bg-[repeating-linear-gradient(90deg,#d1d6db_0_5px,transparent_5px_10px)]" />
      <span
        className={
          pc
            ? 'flex shrink-0 items-center gap-1 rounded-full bg-[#191f28] py-[2px] pl-[7px] pr-[9px] text-[10.5px] font-extrabold leading-[1.4] text-white'
            : 'flex shrink-0 items-center gap-1 rounded-full bg-[#191f28] py-px pl-[5px] pr-[7px] text-[9px] font-extrabold leading-[1.4] text-white'
        }
      >
        <Lock className={pc ? 'h-[11px] w-[11px]' : 'h-[9px] w-[9px]'} /> {ADMIN_ONLY_NOTE}
      </span>
      <span className="h-px flex-1 bg-[repeating-linear-gradient(90deg,#d1d6db_0_5px,transparent_5px_10px)]" />
    </div>
  )
}

function TileBadge({ tileKey, counts, pc }: { tileKey: string; counts: HomeCounts | null; pc: boolean }): JSX.Element | null {
  const badge = badgeForTile(tileKey, counts)
  if (!badge) return null
  if (badge.kind === 'dot') {
    return (
      <span
        aria-label="새 알림"
        className={
          pc
            ? 'absolute right-[10px] top-[10px] z-[3] h-[6px] w-[6px] rounded-full bg-[#f04452] ring-2 ring-white'
            : 'absolute right-[9px] top-[9px] z-[3] h-[6px] w-[6px] rounded-full bg-[#f04452] ring-2 ring-white'
        }
      />
    )
  }
  return (
    <span
      aria-label={`알림 ${badge.text}`}
      className={[
        'absolute z-[3] flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#f04452] px-[5px]',
        pc ? 'right-1 top-1' : 'right-[3px] top-[3px]',
        'text-[11px] font-extrabold leading-none tracking-normal text-white ring-2 ring-white shadow-[0_0_0_2px_#ffffff,0_2px_5px_rgba(240,68,82,0.30)] [font-variant-numeric:tabular-nums]'
      ].join(' ')}
    >
      {badge.text}
    </span>
  )
}

function Tile({
  tile,
  tone,
  pc,
  band,
  counts,
  onOpen
}: {
  tile: ResolvedHomeTile
  tone: HomeSectionTone
  pc: boolean
  band: Band
  counts: HomeCounts | null
  onOpen: (tile: ResolvedHomeTile) => void
}): JSX.Element {
  const Icon = tile.icon
  const fav = tone === 'fav'
  // 토스 스타일 6색: fav 가 아닌 타일은 연한 틴트 칩 + 선명한 단색 아이콘 (fav 는 꽉 찬 #3182f6 + 흰 아이콘 유지)
  const pal = !fav && tile.tone ? HOME_TILE_PALETTE[tile.tone] : null
  const chipStyle: CSSProperties | undefined = pal
    ? { backgroundColor: pal.tint, color: pal.ink, boxShadow: `0 0 0 1px ${pal.ring} inset` }
    : undefined
  const tileSkin = fav
    ? 'border-[#c3dbfb] bg-white shadow-[0_1px_2px_rgba(49,130,246,0.08)]'
    : 'border-[#e5e8eb] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]'

  if (!pc) {
    return (
      <button
        type="button"
        onClick={() => onOpen(tile)}
        title={tile.desc || tile.label}
        className={[
          'relative flex aspect-square w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-[12px] border px-0.5 py-1 text-center transition active:scale-[0.98]',
          tileSkin
        ].join(' ')}
      >
        <span
          className={[
            'flex h-[31px] w-[31px] shrink-0 items-center justify-center rounded-[9px]',
            fav ? 'bg-[#3182f6] text-white shadow-[0_3px_8px_-2px_rgba(49,130,246,0.32)]' : ''
          ].join(' ')}
          style={chipStyle}
        >
          <Icon className="h-[18px] w-[18px]" strokeWidth={fav ? 2 : 2.25} />
        </span>
        <span className="text-[10.4px] font-bold leading-[1.16] tracking-[-0.035em] text-[#191f28] [word-break:keep-all]">{tile.label}</span>
        <TileBadge tileKey={tile.key} counts={counts} pc={false} />
      </button>
    )
  }

  // PC — 크기 밴드(시안과 동일): 위 1줄(작게) / 8열(중간) / 9열(촘촘).
  // 1280(xl) 미만 중간 폭에서는 타일이 작아지므로 칩·글씨·설명을 단계적으로 줄인다(넘침 0).
  const tilePad = band === 'c8' ? 'gap-1 px-1 py-1 lg:py-1.5' : 'gap-1 px-1 py-1'
  const chipSize =
    band === 'top'
      ? 'h-[40px] w-[40px] rounded-[13px] md:h-[48px] md:w-[48px] md:rounded-[15px] lg:h-[52px] lg:w-[52px] lg:rounded-[16px] xl:h-[34px] xl:w-[34px] xl:rounded-[10px] 2xl:h-[38px] 2xl:w-[38px] 2xl:rounded-[11px]'
      : band === 'c9'
        ? 'h-[28px] w-[28px] rounded-[9px] lg:h-[38px] lg:w-[38px] lg:rounded-[12px] xl:h-[40px] xl:w-[40px]'
        : 'h-[28px] w-[28px] rounded-[9px] lg:h-[40px] lg:w-[40px] lg:rounded-[12px] xl:h-[48px] xl:w-[48px] xl:rounded-[15px]'
  const iconSize =
    band === 'top'
      ? 'h-[24px] w-[24px] md:h-[27px] md:w-[27px] lg:h-[29px] lg:w-[29px] xl:h-[19px] xl:w-[19px] 2xl:h-[22px] 2xl:w-[22px]'
      : band === 'c9'
        ? 'h-[17px] w-[17px] lg:h-[21px] lg:w-[21px] xl:h-[22px] xl:w-[22px]'
        : 'h-[17px] w-[17px] lg:h-[22px] lg:w-[22px] xl:h-[27px] xl:w-[27px]'
  const labelSize =
    band === 'top'
      ? 'text-[12.5px] md:text-[14px] lg:text-[14.5px] xl:text-[11.4px] 2xl:text-[12.4px]'
      : band === 'c9'
        ? 'text-[10.4px] lg:text-[12px] xl:text-[13px]'
        : 'text-[10.4px] lg:text-[12.5px] xl:text-[14px]'
  const descSize = band === 'c9' ? 'hidden text-[9.2px] lg:block xl:text-[9.5px]' : 'hidden text-[9.5px] lg:block xl:text-[10.2px]'

  return (
    <button
      type="button"
      onClick={() => onOpen(tile)}
      title={tile.desc ? `${tile.label} — ${tile.desc}` : tile.label}
      className={[
        'relative flex aspect-square w-full flex-col items-center justify-center overflow-hidden rounded-[16px] border text-center transition active:scale-[0.98]',
        tilePad,
        tileSkin
      ].join(' ')}
    >
      <span
        className={[
          'flex shrink-0 items-center justify-center',
          chipSize,
          fav ? 'bg-[#3182f6] text-white shadow-[0_3px_8px_-2px_rgba(49,130,246,0.32)]' : ''
        ].join(' ')}
        style={chipStyle}
      >
        <Icon className={iconSize} strokeWidth={fav ? 2 : 2.25} />
      </span>
      <span className={['font-bold leading-[1.16] tracking-[-0.035em] text-[#191f28] [word-break:keep-all]', labelSize].join(' ')}>
        {tile.label}
      </span>
      {band !== 'top' ? (
        <span className={['font-normal leading-[1.12] tracking-[-0.02em] text-[#6b7684] [word-break:keep-all]', descSize].join(' ')}>
          {tile.desc}
        </span>
      ) : null}
      <TileBadge tileKey={tile.key} counts={counts} pc />
    </button>
  )
}

function Section({
  section,
  pc,
  counts,
  onOpenTile
}: {
  section: ResolvedHomeSection
  pc: boolean
  counts: HomeCounts | null
  onOpenTile: (tile: ResolvedHomeTile) => void
}): JSX.Element {
  const band: Band = pc ? bandFor(section.id) : 'mob'
  const gridCls = pc ? pcGridCols(section.id, section.tiles.length) : 'grid-cols-4'
  return (
    <section className={['min-w-0', cardCls(section.tone, pc)].join(' ')} data-home-section={section.id}>
      <SectionHead section={section} pc={pc} />
      <div className={['grid', pc ? 'gap-2' : 'gap-[7px]', gridCls].join(' ')}>
        {section.tiles.map((tile) => (
          <Tile key={tile.key} tile={tile} tone={section.tone} pc={pc} band={band} counts={counts} onOpen={onOpenTile} />
        ))}
      </div>
    </section>
  )
}

export default function MonocleanHomeGrid({
  variant,
  role,
  mode,
  counts,
  onOpenTile,
  onOpenView,
  now
}: MonocleanHomeGridProps): JSX.Element {
  const pc = variant === 'pc'
  const [clock, setClock] = useState<Date>(() => now ?? new Date())
  useEffect(() => {
    if (now) {
      setClock(now)
      return
    }
    const t = window.setInterval(() => setClock(new Date()), 60000)
    return () => window.clearInterval(t)
  }, [now])

  const sections = buildHomeSections(role, mode)
  const summary = buildHomeSummary(role, counts)
  const fav = sections.find((s) => s.id === 'fav')
  const home = sections.find((s) => s.id === 'home')
  const rest = sections.filter((s) => s.id !== 'fav' && s.id !== 'home')
  const topCols = [fav, home].filter((s): s is ResolvedHomeSection => Boolean(s))

  // 상단 슬림 네이비 요약 바 — 오늘 일정 N · 미콜 DB N · 명함 리드 N (각각 누르면 이동)
  const slim = (
    <div
      className={
        pc
          ? 'flex h-[30px] items-center gap-1.5 rounded-[10px] bg-[#191f28] px-4 text-[11.5px] font-medium text-[#b0b8c4]'
          : 'flex h-[26px] items-center gap-1 rounded-[9px] bg-[#191f28] px-2.5 text-[10px] font-medium text-[#b0b8c4]'
      }
    >
      <span className="mr-0.5 inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-[#3182f6] ring-[3px] ring-[rgba(49,130,246,0.26)]" />
      {summary.map((it, i) => (
        <Fragment key={it.key}>
          {i > 0 ? <span className="text-[#4e5968]">·</span> : null}
          <button
            type="button"
            onClick={() => onOpenView(it.view)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-0.5 transition hover:text-white"
          >
            <span>{it.label}</span>
            <b className="font-extrabold text-white [font-variant-numeric:tabular-nums]">{it.value}</b>
          </button>
        </Fragment>
      ))}
      <span className={['ml-auto min-w-0 truncate pl-2 font-medium text-[#8b95a1]', pc ? 'text-[10.5px]' : 'text-[9px]'].join(' ')}>
        {formatHomeDate(clock, pc ? 'pc' : 'mobile')}
      </span>
    </div>
  )

  if (pc) {
    return (
      <div className="space-y-2" data-home-grid="pc">
        {slim}
        {topCols.length > 0 ? (
          <div
            className="grid grid-cols-1 items-stretch gap-2.5 xl:grid-cols-[var(--sjos-top-cols)]"
            style={{ '--sjos-top-cols': topCols.map((s) => `${s.tiles.length}fr`).join(' ') } as CSSProperties}
          >
            {fav ? <Section section={fav} pc counts={counts} onOpenTile={onOpenTile} /> : null}
            {home ? <Section section={home} pc counts={counts} onOpenTile={onOpenTile} /> : null}
          </div>
        ) : null}
        {rest.map((sec) =>
          sec.id === 'admin' ? (
            <Fragment key={sec.id}>
              <AdminDivider pc />
              <Section section={sec} pc counts={counts} onOpenTile={onOpenTile} />
            </Fragment>
          ) : (
            <Section key={sec.id} section={sec} pc counts={counts} onOpenTile={onOpenTile} />
          )
        )}
      </div>
    )
  }

  // 모바일 — 섹션 순서 그대로 세로 스크롤 (4열 꽉 찬 1:1)
  return (
    <div className="space-y-1.5" data-home-grid="mobile">
      {slim}
      {sections.map((sec) =>
        sec.id === 'admin' ? (
          <Fragment key={sec.id}>
            <AdminDivider pc={false} />
            <Section section={sec} pc={false} counts={counts} onOpenTile={onOpenTile} />
          </Fragment>
        ) : (
          <Section key={sec.id} section={sec} pc={false} counts={counts} onOpenTile={onOpenTile} />
        )
      )}
    </div>
  )
}
