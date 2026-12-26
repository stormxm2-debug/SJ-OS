/**
 * 고객용 '내 요청 한 장' 화면·FC 생성기 SSR 렌더 테스트 (가상 더미 데이터 — 실고객 정보 없음).
 *  - 고객 화면: 섞인 상태 배지·진행률·기존 링크 버튼·링크 없는 항목의 안내·하단 개인정보 안내
 *  - FC 화면: 포함 체크·가린 이름 미리보기·링크 종류·보낸 요청 상태 배지
 * 실행: node --test test/customerRequestHubUi.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const entry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CustomerRequestHubView from './src/renderer/src/components/customer-hub/CustomerRequestHubView'
import CustomerRequestHubPanel from './src/renderer/src/components/customer-hub/CustomerRequestHubPanel'
export function renderView(props) { return renderToStaticMarkup(h(CustomerRequestHubView, props)) }
export function renderPanel(props) { return renderToStaticMarkup(h(CustomerRequestHubPanel, props)) }
`

async function load() {
  const output = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: resolve('.') },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    tsconfig: 'tsconfig.web.json',
    jsx: 'automatic',
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-customer-hub-ui-'))
  const file = join(dir, 'module.cjs')
  await writeFile(file, output.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}

const { renderView, renderPanel } = await load()

const RID = '11111111-2222-4333-8444-555555555555'
const HIRA_AUTH = `https://sj-invest.pages.dev/?hira-auth=1&r=${RID}&t=tok_abc123`
const CLAIM_LINK = 'https://example.com/claim-guide?step=2'

const mixedPayload = {
  id: 'h1abc2def3',
  name: '김○수',
  fc: '담당 설계사',
  createdAt: '2026-12-26',
  items: [
    { key: 'hira', state: 'done', url: HIRA_AUTH },
    { key: 'claim', state: 'received' },
    { key: 'consent', state: 'todo' }
  ]
}

test('고객 화면(390) — 섞인 상태 배지·진행률·링크 없는 항목 안내·하단 안내', () => {
  const html = renderView({ payload: mixedPayload, items: mixedPayload.items })
  assert.ok(html.includes('김○수님, 안녕하세요.'), '가린 이름 인사')
  assert.ok(html.includes('내 요청 한 장'))
  assert.ok(html.includes('완료 1 / 3'), '진행률 완료 X / 3')
  assert.ok(html.includes('data-testid="hub-progress"'))

  // 상태 배지 — 세 항목이 서로 다른 상태
  assert.match(html, /data-testid="hub-state-hira"[^>]*>완료</)
  assert.match(html, /data-testid="hub-state-claim"[^>]*>접수됨</)
  assert.match(html, /data-testid="hub-state-consent"[^>]*>할 일</)

  // 완료 항목은 링크 버튼 대신 마침 안내
  assert.ok(!html.includes('data-testid="hub-go-hira"'), '완료된 심평원은 버튼 없음')
  assert.ok(html.includes('마쳤어요. 감사합니다!'))

  // 링크 없는 청구·동의서는 그 자리에서 준비물·서명 방법을 보여 준다
  assert.ok(html.includes('data-testid="hub-guide-claim"'))
  assert.ok(html.includes('진단서 또는 진료확인서'))
  assert.ok(html.includes('진료비 계산서·영수증'))
  assert.ok(html.includes('data-testid="hub-guide-consent"'))
  assert.ok(html.includes('담당 설계사가 보여 드리는 동의서 내용을 확인해요.'))
  assert.ok(html.includes('신분증을 준비해 주세요.'))

  // 하단 안내 — 개인정보 미포함 + 문의 담당 FC
  assert.ok(html.includes('주민등록번호·휴대폰 번호·질병명·약 이름·비밀번호를 담지 않습니다'))
  assert.ok(html.includes('문의:'))
  assert.ok(html.includes('담당 설계사'))
  assert.ok(html.includes('2026-12-26'))
  assert.ok(!html.includes('김세종'), '실제 이름은 화면에 없음')
})

test('고객 화면 — 포함한 항목만 보여 준다(2개만), 심평원 링크는 기존 공개 주소를 연다', () => {
  const payload = {
    id: 'h2',
    name: '김○수',
    fc: '담당 설계사',
    createdAt: '2026-12-26',
    items: [
      { key: 'hira', state: 'todo', url: HIRA_AUTH },
      { key: 'claim', state: 'todo', url: CLAIM_LINK }
    ]
  }
  const html = renderView({ payload, items: payload.items })
  assert.ok(html.includes('완료 0 / 2'))
  assert.ok(html.includes('data-testid="hub-item-hira"'))
  assert.ok(html.includes('data-testid="hub-item-claim"'))
  assert.ok(!html.includes('data-testid="hub-item-consent"'), '포함하지 않은 항목은 없음')
  assert.ok(html.includes('data-testid="hub-go-hira"'))
  assert.ok(html.includes('hira-auth=1'), '실제 심평원 간편인증 링크')
  assert.ok(html.includes('진료내역 보내기'))
  assert.ok(html.includes('data-testid="hub-go-claim"'))
  assert.ok(html.includes('https://example.com/claim-guide?step=2'))
  // 링크가 있는 청구 항목은 안내 접기 버튼이 있고 기본은 접힘
  assert.ok(html.includes('data-testid="hub-guide-toggle-claim"'))
  assert.ok(!html.includes('data-testid="hub-guide-claim"'))
  assert.ok(!html.includes('data-testid="hub-all-done"'))
})

test('고객 화면 — 모두 완료면 감사 배너', () => {
  const payload = {
    id: 'h3',
    name: '김○수',
    fc: '담당 설계사',
    createdAt: '2026-12-26',
    items: [
      { key: 'claim', state: 'done' },
      { key: 'consent', state: 'done' }
    ]
  }
  const html = renderView({ payload, items: payload.items })
  assert.ok(html.includes('완료 2 / 2'))
  assert.ok(html.includes('data-testid="hub-all-done"'))
  assert.ok(html.includes('모두 마쳤어요'))
})

test('고객 화면 — 잘못된 링크면 안내 카드', () => {
  const html = renderView({ payload: null, items: [], error: '링크가 올바르지 않습니다. 담당 설계사에게 받은 링크를 다시 열어 주세요.' })
  assert.ok(html.includes('data-testid="hub-invalid"'))
  assert.ok(html.includes('링크를 열 수 없어요'))
  assert.ok(html.includes('담당 설계사에게 받은 링크를 다시 열어 주세요.'))
})

const trackerEntry = {
  id: 'h_track_1',
  name: '김세종',
  fc: '김세종 설계사',
  createdAt: '2026-12-26',
  sentAt: '2026-12-26T03:00:00.000Z',
  items: [
    { key: 'hira', state: 'todo', url: HIRA_AUTH },
    { key: 'claim', state: 'received' }
  ]
}

test('FC 생성기(1280) — 가린 이름 미리보기·포함 체크·링크 종류·1~3개 안내', () => {
  const html = renderPanel({
    brandName: 'SJ INVEST',
    staffLabel: '담당 설계사',
    origin: 'https://sj-invest.pages.dev',
    persist: false,
    initialDraft: {
      name: '김세종',
      fcLabel: '담당 설계사',
      include: { hira: true, claim: true },
      links: { hira: HIRA_AUTH }
    },
    initialTracker: []
  })
  assert.ok(html.includes('내 요청 한 장 링크'))
  assert.ok(html.includes('data-testid="hub-name-preview"'))
  assert.match(html, /data-testid="hub-name-preview"[^>]*>.*?김○종/, '가운데를 가린 이름 미리보기')
  assert.ok(html.includes('실제 이름·전화번호·주민번호는 링크에 넣지 않아요'))
  assert.match(html, /data-testid="hub-include-hira"[^>]*checked/, '심평원 체크됨')
  assert.match(html, /data-testid="hub-include-claim"[^>]*checked/, '보험금 체크됨')
  assert.ok(!/data-testid="hub-include-consent"[^>]*checked/.test(html), '동의서는 안 체크됨')
  assert.ok(html.includes('하이픈 간편인증 링크'))
  assert.ok(html.includes('data-testid="hub-generate"'))
  assert.ok(html.includes('data-testid="hub-tracker-empty"'))
  assert.ok(html.includes('아직 보낸 요청이 없어요'))
  // 자동 링크 생성 버튼은 생성기를 넘긴 화면(페이지)에서만 — 여기선 넘기지 않아 숨김
  assert.ok(!html.includes('data-testid="hub-create-auth"'))
})

test('FC 생성기 — 보낸 요청 기록: 전체 상태 배지(발송/접수/완료)와 항목별 상태 버튼', () => {
  const html = renderPanel({
    brandName: 'SJ INVEST',
    origin: 'https://sj-invest.pages.dev',
    persist: false,
    initialTracker: [
      trackerEntry,
      { ...trackerEntry, id: 'h_track_2', items: [{ key: 'consent', state: 'todo' }] },
      { ...trackerEntry, id: 'h_track_3', items: [{ key: 'claim', state: 'done' }] }
    ]
  })
  assert.ok(html.includes('보낸 요청'))
  assert.ok(html.includes('3건'))
  assert.match(html, /data-testid="hub-overall-h_track_1"[^>]*>접수</)
  assert.match(html, /data-testid="hub-overall-h_track_2"[^>]*>발송</)
  assert.match(html, /data-testid="hub-overall-h_track_3"[^>]*>완료</)
  assert.match(html, /data-testid="hub-status-h_track_1-hira"[^>]*>할 일</)
  assert.match(html, /data-testid="hub-status-h_track_1-claim"[^>]*>접수됨</)
  assert.ok(html.includes('김○종님'), '기록의 이름도 가려서 보여 준다')
  assert.ok(html.includes('data-testid="hub-entry-copy-link-h_track_1"'))
  assert.ok(html.includes('data-testid="hub-entry-copy-share-h_track_1"'))
  assert.ok(html.includes('data-testid="hub-entry-remove-h_track_1"'))
  // 상태 칸 안내
  assert.ok(html.includes('할 일 → 접수됨 → 완료'))
})

test('FC 생성기 — 자동 링크 생성기(간편인증·PDF)를 넘기면 버튼이 보인다', () => {
  const html = renderPanel({
    brandName: 'SJ INVEST',
    origin: 'https://sj-invest.pages.dev',
    persist: false,
    initialDraft: { name: '김○수', include: { hira: true } },
    onCreateHiraAuth: async () => ({ ok: true }),
    onCreateHiraPdf: async () => ({ ok: true })
  })
  assert.ok(html.includes('data-testid="hub-create-auth"'))
  assert.ok(html.includes('data-testid="hub-create-pdf"'))
  assert.ok(html.includes('간편인증 링크 만들기'))
  assert.ok(html.includes('0원 PDF 업로드 링크 만들기'))
})

test('고객 화면 — 이미 마친 항목은 다시 하지 않고 남은 것만 이어서(계속 배너·가린 이름 표시)', () => {
  const html = renderView({ payload: mixedPayload, items: mixedPayload.items })
  assert.ok(html.includes('data-testid="hub-continue-banner"'))
  assert.ok(html.includes('이미 마친 1개는 다시 하지 않아도 돼요'))
  assert.ok(html.includes('남은 2개만 이어서'))
  assert.match(html, /data-testid="hub-masked-name"[^>]*>이름 가림: 김○수</)
  assert.ok(!html.includes('data-testid="hub-go-hira"'), '완료 항목은 다시 제출 버튼이 없다')
  assert.ok(!html.includes('김세종'))
  // 모두 완료면 계속 배너 대신 감사 배너만
  const done = renderView({
    payload: { ...mixedPayload, items: [{ key: 'claim', state: 'done' }] },
    items: [{ key: 'claim', state: 'done' }]
  })
  assert.ok(!done.includes('data-testid="hub-continue-banner"'))
  assert.ok(done.includes('data-testid="hub-all-done"'))
})

test('FC 생성기 — 동기화 배지(기기 저장 임시 / 서버 동기화됨)와 새 요청 책임성 입력', () => {
  const localHtml = renderPanel({ brandName: 'SJ INVEST', origin: 'https://sj-invest.pages.dev', persist: false, initialTracker: [], initialSyncMode: 'local' })
  assert.match(localHtml, /data-testid="hub-sync-badge"[^>]*data-sync-mode="local"/)
  assert.ok(localHtml.includes('기기 저장(임시)'))
  assert.ok(localHtml.includes('data-testid="hub-draft-accountability"'))
  assert.ok(localHtml.includes('data-testid="hub-due-date"'))
  assert.ok(localHtml.includes('data-testid="hub-assignee-name"'), '직원 목록이 없으면 담당자 이름 입력')
  assert.ok(localHtml.includes('담당자'))
  assert.ok(localHtml.includes('처리기한'))

  const serverHtml = renderPanel({
    brandName: 'SJ INVEST',
    origin: 'https://sj-invest.pages.dev',
    persist: false,
    initialTracker: [],
    initialSyncMode: 'server',
    currentStaff: { id: 'u-1', name: '김세종 설계사' },
    staffOptions: [
      { id: 'u-1', name: '김세종 설계사' },
      { id: 'u-2', name: '박지훈 설계사' }
    ],
    initialDraft: { name: '김○수', include: { claim: true } }
  })
  assert.match(serverHtml, /data-testid="hub-sync-badge"[^>]*data-sync-mode="server"/)
  assert.ok(serverHtml.includes('서버 동기화됨'))
  assert.ok(serverHtml.includes('<select'))
  assert.ok(serverHtml.includes('data-testid="hub-assignee"'))
  assert.ok(serverHtml.includes('박지훈 설계사'))
  assert.ok(serverHtml.includes('미지정 (인계 대기)'))
})

test('FC 생성기 — 기록에 담당자·처리기한·완료 증빙, 지연·미처리 강조 배지와 건별 동기화 배지', () => {
  const html = renderPanel({
    brandName: 'SJ INVEST',
    origin: 'https://sj-invest.pages.dev',
    persist: false,
    initialSyncMode: 'server',
    staffOptions: [
      { id: 'u-1', name: '김세종 설계사' },
      { id: 'u-2', name: '박지훈 설계사' }
    ],
    initialTracker: [
      {
        ...trackerEntry,
        id: 'h_over',
        name: '김○수',
        assigneeStaffId: 'u-1',
        assigneeName: '김세종 설계사',
        dueAt: '2026-12-24',
        handoffStatus: 'assigned',
        items: [{ key: 'claim', state: 'todo' }]
      },
      { ...trackerEntry, id: 'h_un', name: '박○영', items: [{ key: 'consent', state: 'todo' }] },
      {
        ...trackerEntry,
        id: 'h_done',
        name: '이○희',
        assigneeStaffId: 'u-1',
        assigneeName: '김세종 설계사',
        dueAt: '2026-12-20',
        completedEvidence: '심평원 진료내역 수신 확인',
        serverId: 'hub-uuid-1',
        serverToken: 'ab12cd34'.repeat(8),
        items: [{ key: 'claim', state: 'done' }]
      }
    ]
  })
  assert.match(html, /data-testid="hub-handoff-h_over"[^>]*data-handoff="overdue"[^>]*>지연/)
  assert.match(html, /data-testid="hub-handoff-h_un"[^>]*data-handoff="unassigned"[^>]*>미처리/)
  assert.match(html, /data-testid="hub-handoff-h_done"[^>]*data-handoff="done_evidence"[^>]*>완료 · 증빙 있음/)
  assert.ok(html.includes('data-testid="hub-accountability-h_over"'))
  assert.ok(html.includes('data-testid="hub-entry-assignee-h_over"'))
  assert.ok(html.includes('data-testid="hub-entry-due-h_over"'))
  assert.ok(html.includes('data-testid="hub-entry-evidence-h_done"'))
  assert.ok(html.includes('2026-12-24'))
  assert.ok(html.includes('심평원 진료내역 수신 확인'))
  assert.match(html, /data-testid="hub-entry-sync-h_done"[^>]*>서버 동기화됨</)
  assert.match(html, /data-testid="hub-entry-sync-h_un"[^>]*>기기 저장\(임시\)</)
})
