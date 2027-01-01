/**
 * 고객용 '0원 · 10초 심평원 PDF 업로드 링크' 테스트.
 *  - 고객 화면 규칙(동의 미체크 차단·생년월일 검증·안내 문구·링크)
 *  - 엣지 공용 규칙(랜덤 토큰·sha256 해시·만료/1회용·경로 검증·파일 검증)
 * 실행: node --test test/hiraUploadLink.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bundled = await build({
  stdin: {
    contents: `
      export * as client from './src/renderer/src/services/health-record/hiraUploadLink.ts'
      export * as edge from './supabase/functions/health-upload-public/rules.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: {
    '@renderer': resolve(root, 'src/renderer/src'),
    '@shared': resolve(root, 'src/shared')
  }
})
const dir = await mkdtemp(join(tmpdir(), 'sj-hira-upload-'))
const file = join(dir, 'mod.mjs')
await writeFile(file, bundled.outputFiles[0].text, 'utf8')
const { client: C, edge: E } = await import(file)

const RID = '11111111-2222-4333-8444-555555555555'
const STAFF = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

test('고객용 업로드 링크 형식 — ?hira-upload=1&r=&t= (값은 인코딩)', () => {
  const url = C.buildHiraUploadUrl('https://sj-invest.pages.dev/', RID, 'abc123')
  assert.equal(url, `https://sj-invest.pages.dev/?hira-upload=1&r=${RID}&t=abc123`)
  const enc = C.buildHiraUploadUrl('https://x.test', 'a b', 't&t=1')
  assert.ok(enc.includes('r=a%20b&t=t%26t%3D1'))
  const parsed = C.parseHiraUploadParams('?hira-upload=1&r=r1&t=t1')
  assert.deepEqual(parsed, { linked: true, r: 'r1', t: 't1' })
  assert.equal(C.parseHiraUploadParams('?hr=1&r=r1&t=t1').linked, false)
})

test('카톡 안내 문구 — 고객명·브랜드·링크·비용 없음·10초 완료·24시간 1회용 포함', () => {
  const url = C.buildHiraUploadUrl('https://sj-invest.pages.dev', RID, 'tok')
  const text = C.buildHiraUploadShareText({ customerName: '홍길동', brandName: 'SJ INVEST', url })
  assert.ok(text.includes('[SJ INVEST] 홍길동님,'))
  assert.ok(text.includes('심평원에서 내 진료정보 PDF를 받아'))
  assert.ok(text.includes('비용 없음 · 10초 완료!'))
  assert.ok(text.includes(url))
  assert.ok(text.includes('24시간 이내 1회용 링크'))
  // 이름이 없어도 링크는 그대로 들어간다
  const anon = C.buildHiraUploadShareText({ customerName: '  ', brandName: 'SJ INVEST', url })
  assert.ok(anon.includes(url) && !anon.includes('님,'))
  // '내가 먹는 약' 자료면 문구의 문서 이름이 바뀐다
  const med = C.buildHiraUploadShareText({ customerName: '홍길동', brandName: 'SJ INVEST', url, kindLabel: '내가 먹는 약' })
  assert.ok(med.includes('내가 먹는 약 PDF'))
})

test('동의 미체크 시 업로드 차단 — 체크 전에는 절대 통과하지 않는다', () => {
  const blocked = C.canSubmitHiraUpload({ consent: false, fileCount: 1, needsUnlock: false, birth: '' })
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /동의/)
  const noFile = C.canSubmitHiraUpload({ consent: true, fileCount: 0, needsUnlock: false, birth: '' })
  assert.equal(noFile.ok, false)
  assert.match(noFile.error, /PDF나 사진/)
  const ok = C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: false, birth: '' })
  assert.equal(ok.ok, true)
  const busy = C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: false, birth: '', busy: true })
  assert.equal(busy.ok, false)
})

test('잠긴 PDF 는 생년월일 8자리(유효한 날짜)가 있어야 제출 가능', () => {
  assert.equal(C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: true, birth: '' }).ok, false)
  assert.equal(C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: true, birth: '1990010' }).ok, false)
  assert.equal(C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: true, birth: '19901301' }).ok, false)
  assert.equal(C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: true, birth: '19900230' }).ok, false)
  assert.equal(C.canSubmitHiraUpload({ consent: true, fileCount: 1, needsUnlock: true, birth: '19900228' }).ok, true)
  // 생년월일 검증 함수 자체
  assert.equal(C.birth8Problem(''), '생년월일 8자리를 입력해 주세요.')
  assert.match(C.birth8Problem('1990010'), /8자리/)
  assert.equal(C.birth8Problem('1990-01-01'), null, '하이픈은 무시하고 숫자만 본다')
  assert.match(C.birth8Problem('18991231'), /다시 확인/)
  assert.match(C.birth8Problem('29990101'), /다시 확인/)
  // 잠금 해제 비밀번호 후보: 8자리 → 6자리 순
  assert.deepEqual(C.pdfPasswordCandidates('19900101'), ['19900101', '900101'])
  assert.deepEqual(C.pdfPasswordCandidates(''), [])
})

test('올릴 수 있는 파일 — PDF·JPG·PNG·GIF·WEBP 만, 나머지는 거른다', () => {
  const picked = [
    { name: '진료.pdf', type: 'application/pdf' },
    { name: '캡처.png', type: 'image/png' },
    { name: '사진.jpg', type: '' },
    { name: '프로그램.exe', type: 'application/x-msdownload' },
    { name: '아이폰.heic', type: 'image/heic' }
  ]
  const { ok, rejected } = C.filterHiraUploadFiles(picked)
  assert.equal(ok.length, 3)
  assert.equal(rejected, 2)
  assert.equal(C.uploadableKindOf({ name: 'a.PDF', type: '' }), 'pdf')
  assert.equal(C.uploadableKindOf({ name: 'x.txt', type: 'text/plain' }), null)
  assert.equal(C.fileTooLarge(10 * 1024 * 1024), false)
  assert.equal(C.fileTooLarge(10 * 1024 * 1024 + 1), true)
})

test('랜덤 토큰 — 24바이트(48 hex), 매번 다르고, DB에는 sha256(id:token) 해시만', async () => {
  assert.equal(E.TOKEN_BYTES, 24)
  const a = E.randomToken()
  const b = E.randomToken()
  assert.match(a, /^[0-9a-f]{48}$/)
  assert.notEqual(a, b)
  const { token, tokenHash } = await E.issueLinkToken(RID)
  assert.match(token, /^[0-9a-f]{48}$/)
  assert.equal(tokenHash, await E.sha256Hex(`${RID}:${token}`))
  assert.match(tokenHash, /^[0-9a-f]{64}$/)
  assert.equal(await E.tokenMatches(RID, token, tokenHash), true)
  assert.equal(await E.tokenMatches(RID, token, '0'.repeat(64)), false)
  assert.equal(await E.tokenMatches(RID, 'wrong', tokenHash), false)
  assert.equal(await E.tokenMatches(RID, token, null), false)
  // 알려진 sha256 벡터
  assert.equal(await E.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(E.HIRA_UPLOAD_TTL_MS, 24 * 60 * 60 * 1000)
})

test('링크 만료·1회용 판정', () => {
  const now = Date.parse('2026-12-24T00:00:00Z')
  const future = '2026-12-25T00:00:00Z'
  const past = '2026-12-23T23:59:00Z'
  assert.equal(E.canClaimLink('awaiting_customer', null, future, now).ok, true)
  const used = E.canClaimLink('completed', null, future, now)
  assert.equal(used.ok, false)
  assert.equal(used.code, 'LINK_USED')
  const usedAt = E.canClaimLink('awaiting_customer', '2026-12-23T23:00:00Z', future, now)
  assert.equal(usedAt.code, 'LINK_USED')
  const expired = E.canClaimLink('awaiting_customer', null, past, now)
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'LINK_INVALID')
  assert.equal(E.canClaimLink('awaiting_customer', null, null, now).ok, false)
  assert.equal(E.canClaimLink('expired', null, future, now).ok, false)
})

test('링크 origin 검증 — http(s) 호스트만 허용(경로·스크립트 주입 차단)', () => {
  assert.equal(E.sanitizeOrigin('https://sj-invest.pages.dev/'), 'https://sj-invest.pages.dev')
  assert.equal(E.sanitizeOrigin('http://localhost:5173'), 'http://localhost:5173')
  assert.equal(E.sanitizeOrigin('https://evil.test/path'), '')
  assert.equal(E.sanitizeOrigin('javascript:alert(1)'), '')
  assert.equal(E.sanitizeOrigin('https://a.test"onload'), '')
  assert.equal(E.sanitizeOrigin('file:///C:/x'), '')
})

test('공개 업로드 파일 검증 — 형식·개수·용량·이름 정리', () => {
  const ok = E.validatePublicFiles([
    { name: '진료정보.pdf', size: 1024, contentType: 'application/pdf' },
    { name: '사진.png', size: 2048, contentType: 'image/png; charset=binary' }
  ], { requireSize: true })
  assert.equal(ok.ok, true)
  assert.equal(ok.files[0].ext, 'pdf')
  assert.equal(ok.files[0].kind, 'pdf')
  assert.equal(ok.files[1].ext, 'png')
  assert.equal(ok.files[1].kind, 'image')
  assert.equal(ok.files[1].contentType, 'image/png')

  const badType = E.validatePublicFiles([{ name: 'x.exe', size: 10, contentType: 'application/x-msdownload' }])
  assert.equal(badType.ok, false)
  const tooBig = E.validatePublicFiles([{ name: 'big.pdf', size: 10 * 1024 * 1024 + 1, contentType: 'application/pdf' }])
  assert.equal(tooBig.ok, false)
  const empty = E.validatePublicFiles([{ name: 'a.pdf', size: 0, contentType: 'application/pdf' }], { requireSize: true })
  assert.equal(empty.ok, false)
  const many = E.validatePublicFiles(Array.from({ length: E.MAX_PUBLIC_FILES + 1 }, () => ({ name: 'a.pdf', size: 10, contentType: 'application/pdf' })))
  assert.equal(many.ok, false)
  assert.equal(E.validatePublicFiles([]).ok, false)
  // 이름은 80자로 자르고 제어문자는 제거
  const long = E.validatePublicFiles([{ name: 'a'.repeat(200) + '.pdf', size: 10, contentType: 'application/pdf' }])
  assert.equal(long.ok, true)
  assert.equal(long.files[0].name.length, 80)
})

test('완료 경로 검증 — 이 링크 주인(설계사) 폴더의 랜덤 파일만 인정', () => {
  const good = `${STAFF}/12345678-1234-4234-8234-123456789abc.pdf`
  assert.equal(E.isValidUploadPath(good, STAFF), true)
  assert.equal(E.isValidUploadPath(`${STAFF}/12345678-1234-4234-8234-123456789abc.jpg`, STAFF), true)
  assert.equal(E.isValidUploadPath(`${STAFF}/12345678-1234-4234-8234-123456789abc.pdf`, 'ffffffff-ffff-4fff-8fff-ffffffffffff'), false, '다른 직원 폴더')
  assert.equal(E.isValidUploadPath(`${STAFF}/../other.pdf`, STAFF), false)
  assert.equal(E.isValidUploadPath(`${STAFF}/12345678-1234-4234-8234-123456789abc.exe`, STAFF), false)
  assert.equal(E.isValidUploadPath(`not-a-path`, STAFF), false)
  assert.equal(E.isValidUploadPath(good, 'not-uuid'), false)
  assert.equal(E.kindOfPath(good), 'pdf')
  assert.equal(E.kindOfPath(good.replace(/\.pdf$/, '.webp')), 'image')
})

test('동의 글 — 자료가 AI 회사(Anthropic, 미국)로 간다는 것과 30일 보관을 알린다', () => {
  const flat = C.HIRA_UPLOAD_CONSENT.details.map(([k, v]) => `${k}: ${v}`).join('\n')
  assert.ok(flat.includes('국외 이전') && flat.includes('Anthropic') && flat.includes('미국'))
  assert.ok(flat.includes('30일'))
  assert.ok(flat.includes('동의하지 마시고'), '원하지 않을 때 어떻게 하는지 알려 준다')
})

test('발급한 경로 목록(signedPaths) — 없거나 이상한 값은 빈 목록', () => {
  assert.deepEqual(E.signedPathsOf(null), [])
  assert.deepEqual(E.signedPathsOf({ signedPaths: 'x' }), [])
  assert.deepEqual(E.signedPathsOf({ signedPaths: ['a', 1, null, 'b'] }), ['a', 'b'])
})

test('엣지 함수 소스 불변식 — 동의 필수·provider 구분·토큰 해시만·개인정보 로그 없음', async () => {
  const fn = await readFile(join(root, 'supabase/functions/health-upload-public/index.ts'), 'utf8')
  assert.ok(fn.includes("if (body.consent !== true) return json({ ok: false, error: '민감정보 수집·이용 동의가 필요합니다.' }, 400)"))
  assert.ok(fn.includes("row.provider !== 'upload-link'"))
  assert.ok(fn.includes("provider: 'upload'"))
  assert.ok(fn.includes("code: 'LINK_USED'"))
  assert.ok(fn.includes("update({ status: 'completed', link_used_at: nowIso"))
  // 토큰 원문을 만들 때 해시로만 저장하는지(issueLinkToken 결과 tokenHash 저장)
  assert.ok(fn.includes('link_token_hash: tokenHash'))
  assert.ok(!fn.includes('link_token_hash: token,'), '토큰 원문을 DB에 저장하면 안 된다')
  // 생년월일은 서버로 오지 않는다 — 함수가 birth 관련 값을 읽지 않는다
  assert.ok(!/body\.birth|body\.birthday|body\.password/i.test(fn))
  // 발급한 경로를 적어 두지 못하면 올리기 주소를 내주지 않는다(30일 뒤 지울 수 있게)
  assert.ok(fn.includes('if (noted.error)'))
  assert.ok(fn.indexOf('if (noted.error)') < fn.indexOf('return json({ ok: true, uploads })'))
  // 로그에 토큰·고객명·경로를 남기지 않는다
  const logs = fn.match(/console\.(log|error|warn)\([^\n]*/g) ?? []
  assert.ok(logs.length > 0)
  for (const line of logs) assert.ok(!/\btoken\b|\burl\b|customerName|\bpath\b/.test(line), `로그에 민감정보 금지: ${line}`)

  const svc = await readFile(join(root, 'src/renderer/src/services/health-record/hiraUploadService.ts'), 'utf8')
  assert.ok(!/birth/i.test(svc), '클라이언트 업로드 서비스는 생년월일을 다루지 않는다')
  const page = await readFile(join(root, 'src/renderer/src/pages/HiraUploadPage.tsx'), 'utf8')
  assert.ok(page.includes('disabled={!canPress}'), '동의 전에는 업로드 버튼 비활성')
  assert.ok(page.includes('const canPress = !busy && consent && files.length > 0'))
  assert.ok(!/console\.log/.test(page), '고객 화면은 입력값을 로그로 남기지 않는다')
  assert.ok(page.includes('unlockPdf'), '잠긴 PDF 는 브라우저에서 생년월일로 해제')
})
