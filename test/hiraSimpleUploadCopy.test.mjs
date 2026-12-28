/**
 * 건강기록 조회 — 업로드 패널 초심플 문구 개편(느낌표(!) 스타일) 소스 불변식.
 *  - 1. 고객 선택 / 2. 자료 종류 / 3. PDF·사진 올리기 / 올리고 바로 분석하기
 *  - 긴 설명(받는 법·보안 저장소·이름 입력 안내)은 사라지고, 기능 id·핸들러·버튼은 그대로 남는다
 * 실행: node --test test/hiraSimpleUploadCopy.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const panelPath = join(root, 'src/renderer/src/components/health-record/HealthUploadPanel.tsx')
const panel = await readFile(panelPath, 'utf8')

test('3단계 제목 — 1. 고객 선택 · 2. 자료 종류 · 3. PDF·사진 올리기', () => {
  assert.ok(panel.includes('1. 고객 선택'))
  assert.ok(panel.includes('2. 자료 종류'))
  assert.ok(panel.includes('3. PDF·사진 올리기'))
  assert.ok(!panel.includes('누구 자료인가요?'))
  assert.ok(!panel.includes('어떤 자료인가요?'))
  assert.ok(!panel.includes('>파일 올리기<'))
})

test('1. 고객 선택 — 짧은 placeholder, 도움말 문장 제거', () => {
  assert.ok(panel.includes('placeholder="고객 이름 검색 또는 직접 입력"'))
  assert.ok(!panel.includes('이름을 치면 내 고객이 아래에 나옵니다'))
  assert.ok(!panel.includes('목록에서 고르면 그 고객에 연결되고'))
  assert.ok(panel.includes('id="health-upload-customer"'))
  assert.ok(panel.includes('setCustomerPhone(c.phone ?? \'\')'))
})

test('3. PDF·사진 올리기 — 드롭존 한 줄 + 작은 안내 한 줄, 긴 설명 제거', () => {
  assert.ok(panel.includes('>PDF·사진 올리기</span>'))
  assert.ok(panel.includes('비밀번호 걸린 PDF는 생년월일로 해제'))
  assert.ok(panel.includes('심평원 열기'))
  assert.ok(!panel.includes('심평원 열기 (자료 받는 곳)'))
  assert.ok(!panel.includes('여기를 눌러 파일 고르기'))
  assert.ok(!panel.includes('받는 법:'))
  assert.ok(!panel.includes('파일은 보안 저장소에 보관되고'))
  assert.ok(panel.includes('올리고 바로 분석하기'))
  assert.ok(panel.includes('id="health-upload-files"'))
})

test('올린 자료 — 1줄 행: 배지 하나(결과 있음·대기·분석 전) + 짧은 날짜 + 열기/분석', async () => {
  const row = await readFile(join(root, 'src/renderer/src/services/health-record/healthUploadRow.ts'), 'utf8')
  assert.ok(row.includes("label: '결과 있음'"))
  assert.ok(row.includes("label: '대기'"))
  assert.ok(row.includes("label: '분석 전'"))
  assert.ok(panel.includes('uploadRowBadge(u)'))
  assert.ok(panel.includes('uploadRowActionLabel(u)'))
  assert.ok(panel.includes('shortStamp(u.createdAt)'))
  // 옛 군더더기·중복 칩은 화면에서 사라졌다
  for (const gone of ['인증 대기 중', '업로드 대기 중', '결과 보기', '분석 완료 · 결과 보기', 'AI로 분석', '간편인증 결과 · 상병코드 포함', '고객 직접 업로드 완료', '동의 접수']) {
    assert.ok(!panel.includes(gone), `옛 문구 제거: ${gone}`)
  }
  assert.ok(!panel.includes('진료 ${u.resultCount ?? 0}건'), '건수 줄은 배지 툴팁으로만')
})

test('기능 보존 — 발송 바·실시간 동기화·저장/분석/삭제 핸들러는 그대로', () => {
  assert.ok(panel.includes('<HiraQuickSendBar customerName={customerName} customerId={customerId} customerPhone={customerPhone} kind={kind} />'))
  assert.ok(panel.includes('useRealtimeSync(HIRA_UPLOAD_RT_TABLES, () => void reload())'))
  assert.ok(panel.includes('saveHealthUpload('))
  assert.ok(panel.includes('extractUpload('))
  assert.ok(panel.includes('deleteHealthUpload('))
  assert.ok(panel.includes('data-upload-status='))
  assert.ok(!/console\.log/.test(panel))
})
