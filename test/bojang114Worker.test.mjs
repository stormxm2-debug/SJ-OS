/**
 * bojang114 / 오마이매니저 자동 조회 워커 뼈대 — 단위 테스트 (실제 로그인·네트워크 없음).
 * 실행: node --test test/bojang114Worker.test.mjs
 *
 * 검증 범위:
 *  1) 설정 기본값 — DRY_RUN=true · 기본 포털 · 최소 간격/재시도 상한 · .env 파싱
 *  2) 마스킹 — 비밀번호·JWT·주민번호·전화·이메일·URL 토큰 / 로거 secret
 *  3) 입력 검증 — sj-os.underwriting-class.v1 · 플랜 코드 · 간편/건강체 정합 · 주민번호 거부 · 최소 고객정보
 *  4) 플랜 매핑 — 6개 플랜 → lifefire/fire · 건강체/간편(3.x.5) 검색어·고지기간 · referral 보류
 *  5) 셀렉터 설정 — 기본값 null(추측 없음) · 기록 파일 병합 · 빠진 셀렉터 목록
 *  6) 레이트 리미터 — 최소 간격 · 1회 요청 상한
 *  7) 로그인 확인 — JWT 확보 → SPA 진입 → 캡처·요약 저장, 토큰은 로그·요약에 남지 않음 / 실패·자동로그인
 *  8) 실제 조회 뼈대 — 검색 셀렉터 없으면 not_recorded, 있으면 플랜별 모드·검색어로 조회
 *  9) CLI DRY_RUN — 입력 검증·미리보기 JSON 저장(브라우저 안 엶), 잘못된 입력 거부
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const bundled = await build({
  stdin: {
    contents: `
      export * from './workers/bojang114-worker/src/config.ts'
      export * from './workers/bojang114-worker/src/mask.ts'
      export * from './workers/bojang114-worker/src/logger.ts'
      export * from './workers/bojang114-worker/src/inputSchema.ts'
      export * from './workers/bojang114-worker/src/planMapper.ts'
      export * from './workers/bojang114-worker/src/selectorConfig.ts'
      export * from './workers/bojang114-worker/src/rateLimit.ts'
      export * from './workers/bojang114-worker/src/portalClient.ts'
      export * from './workers/bojang114-worker/src/playwrightDriver.ts'
      export * from './workers/bojang114-worker/src/index.ts'
    `,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@shared': resolve(root, 'src/shared') },
  plugins: [
    {
      // 단위 테스트에서는 실제 브라우저를 띄우지 않는다 — playwright 모듈만 stub.
      name: 'stub-playwright',
      setup(b) {
        b.onResolve({ filter: /^playwright$/ }, () => ({ path: 'playwright-stub', namespace: 'pwstub' }))
        b.onLoad({ filter: /.*/, namespace: 'pwstub' }, () => ({
          contents:
            'export const chromium = { launchPersistentContext: async () => { throw new Error("playwright stub: 브라우저 실행 안 함") } }; export default {}',
          loader: 'js'
        }))
      }
    }
  ]
})
const bundleDir = await mkdtemp(join(tmpdir(), 'sj-bojang114-worker-'))
const bundleFile = join(bundleDir, 'mod.mjs')
await writeFile(bundleFile, bundled.outputFiles[0].text, 'utf8')
const mod = await import(bundleFile)

const {
  loadConfig,
  parseDotEnv,
  parseDryRun,
  describeConfig,
  DEFAULT_PORTAL_URL,
  DEFAULT_SPA_URL,
  DEFAULT_JWT_PATH,
  maskSensitive,
  maskId,
  maskName,
  maskBirthDate,
  maskJwtToken,
  redactUrl,
  maskDeep,
  createLogger,
  parseWorkerInput,
  InputValidationError,
  normalizeGender,
  normalizeBirthDate,
  buildLookupProfiles,
  buildProfilesFromPayload,
  summarizeProfiles,
  BOJANG_PLAN_MAP,
  ALL_PLAN_CODES,
  lookbackYearsFromCode,
  defaultSelectorConfig,
  mergeSelectorConfig,
  loadSelectorConfig,
  missingLoginSelectors,
  missingSearchSelectors,
  isSearchReady,
  createRateLimiter,
  RateLimitExceededError,
  createRunRateLimiter,
  buildSpaUrl,
  extractJwtToken,
  looksLikeJwt,
  resolveLoginUrl,
  timestampForFile,
  verifyLogin,
  lookupOnce,
  parseCliArgs,
  buildDryRunPreview,
  runCli
} = mod

// 실제 서버가 아니라 형식만 JWT 모양인 가짜 토큰
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'

function makePayload(overrides = {}) {
  return {
    schema: 'sj-os.underwriting-class.v1',
    generatedAt: '2026-12-24T10:00:00.000Z',
    underwritingType: 'simplified',
    grade: 'simplified',
    gradeLabel: '간편심사(간편)',
    recommendedPlan: '3.3.5',
    simplifiedCode: '3.3.5',
    lookback: { recentMonths: 3, historyYears: 3, majorYears: 5 },
    requestedPlans: ['cancer', 'driver'],
    flags: { recent3m: false, test1y: false, history5y: true, major5y: false, chronicDisease: false, pendingDiagnosis: false, undatedCount: 0 },
    reasons: ['최근 3개월 고지 문항 통과. 최근 3년 이내 입원·수술 — 3.3.5'],
    caution: '실제 인수 여부는 보험사별 지침·질병코드에 따라 달라질 수 있어 최종 청약 전 확인 필요',
    source: { totalRecords: 0, undatedCount: 0, usedDisclosure: false, usedChecklist: true, usedMedicalText: false },
    ...overrides
  }
}

function makeFakeDriver(opts = {}) {
  const calls = { openPortal: 0, autoLogin: [], issueJwt: 0, openSpa: [], capture: [], search: [], close: 0 }
  let n = 0
  return {
    calls,
    hasAutoLogin: () => opts.hasAutoLogin === true,
    openPortal: async () => {
      calls.openPortal += 1
      if (opts.failOpen) throw new Error('포털 열기 실패(테스트)')
    },
    attemptAutoLogin: async (id, pw) => {
      calls.autoLogin.push({ id, pw })
      return true
    },
    issueJwt: async () => {
      calls.issueJwt += 1
      n += 1
      if (typeof opts.jwt === 'function') return opts.jwt(n)
      if (opts.jwt) return opts.jwt
      return { ok: true, token: FAKE_JWT, tokenPath: 'token', status: 200 }
    },
    openSpa: async (url) => {
      calls.openSpa.push(url)
      return { title: '한장 보험료 비교', finalUrl: url }
    },
    capture: async (outDir, prefix) => {
      calls.capture.push(prefix)
      return { screenshotPath: join(outDir, `${prefix}.png`), pdfPath: join(outDir, `${prefix}.pdf`) }
    },
    searchOnSpa: async (keyword) => {
      calls.search.push(keyword)
      return opts.rows ?? [{ company: '테스트보험', product: '암보험 간편', premium: '35,000원' }]
    },
    close: async () => {
      calls.close += 1
    }
  }
}

// ── 1) 설정 ────────────────────────────────────────────────────────────────
test('config: 안전 기본값 — DRY_RUN=true · 기본 포털/SPA/JWT 경로 · 간격 하한 · 재시도 상한', () => {
  const baseDir = join(bundleDir, 'cfg')
  const cfg = loadConfig({}, { baseDir })
  assert.equal(cfg.portalUrl, DEFAULT_PORTAL_URL)
  assert.equal(cfg.portalUrl, 'https://samsung.bojang114.com')
  assert.equal(cfg.spaUrl, DEFAULT_SPA_URL)
  assert.equal(cfg.jwtPath, DEFAULT_JWT_PATH)
  assert.equal(cfg.dryRun, true)
  assert.equal(cfg.manualLogin, true)
  assert.equal(cfg.requestMinIntervalMs, 2000)
  assert.equal(cfg.maxRetries, 2)
  assert.equal(cfg.headless, false)
  assert.equal(cfg.outDir, resolve(baseDir, './out'))
  assert.equal(cfg.selectorsPath, resolve(baseDir, './bojang-selectors.json'))

  // 하한·상한
  const low = loadConfig({ REQUEST_MIN_INTERVAL_MS: '100', MAX_RETRIES: '99' }, { baseDir })
  assert.equal(low.requestMinIntervalMs, 300)
  assert.equal(low.maxRetries, 5)
  // 오마이매니저 계열 교체
  const alt = loadConfig({ BOJANG_PORTAL_URL: 'https://ga.ohmymanager.com', DRY_RUN: 'false' }, { baseDir })
  assert.equal(alt.portalUrl, 'https://ga.ohmymanager.com')
  assert.equal(alt.dryRun, false)
  // --dry-run 플래그는 env 보다 우선
  assert.equal(loadConfig({ DRY_RUN: 'false' }, { baseDir, forceDryRun: true }).dryRun, true)

  const desc = describeConfig(cfg)
  assert.ok(desc.includes('DRY_RUN=true'))
  assert.equal(loadConfig({ BOJANG_USER_PW: 'sup3r-secret!' }, { baseDir }).userPassword, 'sup3r-secret!')
  assert.ok(!describeConfig(loadConfig({ BOJANG_USER_PW: 'sup3r-secret!' }, { baseDir })).includes('sup3r-secret!'))
})

test('config: parseDryRun · parseDotEnv', () => {
  assert.equal(parseDryRun(undefined), true)
  assert.equal(parseDryRun('true'), true)
  assert.equal(parseDryRun('false'), false)
  assert.equal(parseDryRun(' OFF '), false)
  assert.equal(parseDryRun('0'), false)
  assert.equal(parseDryRun('yes'), true)
  const env = parseDotEnv('# 주석\nBOJANG_USER_ID=abc\nDRY_RUN="true"\nQUOTED=\'x y\'\n빈줄\n=skip\n')
  assert.deepEqual(env, { BOJANG_USER_ID: 'abc', DRY_RUN: 'true', QUOTED: 'x y' })
})

// ── 2) 마스킹 ──────────────────────────────────────────────────────────────
test('mask: ID/PW/JWT/주민번호/전화/이메일/URL 토큰 마스킹', () => {
  assert.equal(maskId('abcd1234'), 'ab***')
  assert.equal(maskId('a'), '***')
  assert.equal(maskName('홍길동'), '홍*동')
  assert.equal(maskBirthDate('1990-04-19'), '1990-**-**')
  assert.equal(maskJwtToken(FAKE_JWT), `[JWT ${FAKE_JWT.length}자]`)

  const line = `login id=${'abcd1234'} pw=superSecret1 rrn 900101-1234567 phone 010-1234-5678 mail kim@naver.com jwt=${FAKE_JWT}`
  const masked = maskSensitive(line)
  for (const secret of ['superSecret1', '900101-1234567', '010-1234-5678', 'kim@naver.com', FAKE_JWT]) {
    assert.ok(!masked.includes(secret), `마스킹 실패: ${secret}`)
  }
  assert.ok(masked.includes('[주민번호]'))
  assert.ok(masked.includes('[비밀번호]'))
  assert.ok(masked.includes('[JWT]'))
  assert.ok(masked.includes('010-****-5678'))
  assert.ok(masked.includes('k***@naver.com'))

  // 비번·아이디 라벨
  assert.ok(!maskSensitive('password=hunter2').includes('hunter2'))
  assert.ok(maskSensitive('password=hunter2').includes('[비밀번호]'))
  assert.ok(!maskSensitive('userId=kimsejong66').includes('kimsejong66'))
  // 등록된 비밀값
  assert.equal(maskSensitive('값은 hunter2 입니다', { '[비밀번호]': 'hunter2' }), '값은 [비밀번호] 입니다')

  // URL 토큰 가림
  const url = 'https://mmlfcp3.ohmymanager.com/index.html?token=abc123secret&path=lifefire&device=WEB'
  const red = redactUrl(url)
  assert.ok(!red.includes('abc123secret'))
  assert.ok(red.includes('path=lifefire'))
  // maskDeep
  const deep = maskDeep({ token: 'abc', jwt: FAKE_JWT, nested: { pw: 'x', note: '900101-1234567' } })
  assert.equal(deep.token, '[비밀값]')
  assert.equal(deep.nested.pw, '[비밀값]')
  assert.equal(deep.nested.note, '[주민번호]')
})

test('logger: secret 등록 후 모든 로그 줄에서 비밀값 제거', () => {
  const logger = createLogger({ prefix: 'test' })
  logger.secret(FAKE_JWT, '[JWT]')
  logger.secret('sup3r-secret!', '[비밀번호]')
  logger.info(`토큰=${FAKE_JWT} 비번=sup3r-secret!`)
  const all = logger.lines.join('\n')
  assert.ok(!all.includes(FAKE_JWT))
  assert.ok(!all.includes('sup3r-secret!'))
  assert.ok(all.includes('[JWT]'))
  assert.ok(all.includes('[비밀번호]'))
})

// ── 3) 입력 검증 ────────────────────────────────────────────────────────────
test('inputSchema: sj-os.underwriting-class.v1 정상 파싱 + customer 정규화', () => {
  assert.equal(normalizeGender('남'), 'male')
  assert.equal(normalizeGender('F'), 'female')
  assert.equal(normalizeGender('4'), 'female')
  assert.equal(normalizeGender('x'), null)
  assert.equal(normalizeBirthDate('19900419'), '1990-04-19')
  assert.equal(normalizeBirthDate('1990-13-01'), null)
  assert.equal(normalizeBirthDate('1990-02-30'), null)

  const raw = { ...makePayload({ requestedPlans: ['cancer', 'driver', 'comprehensive', 'cancer'] }), customer: { birthDate: '19900419', gender: '남' } }
  const input = parseWorkerInput(raw, { today: new Date(2026, 11, 24) })
  assert.equal(input.uwClass.schema, 'sj-os.underwriting-class.v1')
  assert.equal(input.uwClass.simplifiedCode, '3.3.5')
  assert.equal(input.uwClass.grade, 'simplified')
  assert.equal(input.uwClass.gradeLabel, '간편심사(간편)')
  assert.deepEqual(input.uwClass.requestedPlans, ['driver', 'comprehensive', 'cancer'])
  assert.equal(input.customer.birthDate, '1990-04-19')
  assert.equal(input.customer.gender, 'male')

  // 래퍼 형태도 허용
  const wrapped = parseWorkerInput({ uwClass: makePayload({ underwritingType: 'standard', grade: 'standard', recommendedPlan: 'standard', simplifiedCode: null }), customer: { birthDate: '1990-04-19', gender: 'female' } })
  assert.equal(wrapped.uwClass.underwritingType, 'standard')
  assert.equal(wrapped.customer.gender, 'female')
})

test('inputSchema: 주민번호 뒷자리(13자리)·주민번호 키 거부', () => {
  const withRrnValue = { ...makePayload(), customer: { birthDate: '1990-04-19', gender: 'male', note: '900101-1234567' } }
  assert.throws(() => parseWorkerInput(withRrnValue), (e) => e instanceof InputValidationError && e.errors.some((m) => m.includes('주민등록번호')))

  const withRrnKey = { ...makePayload(), rrn: '9001011234567' }
  assert.throws(() => parseWorkerInput(withRrnKey), (e) => e instanceof InputValidationError && e.errors.some((m) => m.includes('주민등록번호')))
})

test('inputSchema: 스키마·플랜 코드·등급 정합성·고객정보 필수 검증', () => {
  assert.throws(() => parseWorkerInput({ hello: 'world' }), (e) => e instanceof InputValidationError && e.errors.some((m) => m.includes('schema')))
  assert.throws(() => parseWorkerInput(makePayload({ requestedPlans: ['driver', 'bogus'] })), (e) => e.errors.some((m) => m.includes('bogus')))
  assert.throws(() => parseWorkerInput(makePayload({ requestedPlans: [] })), (e) => e.errors.some((m) => m.includes('requestedPlans')))
  assert.throws(
    () => parseWorkerInput(makePayload({ recommendedPlan: '3.5.5', simplifiedCode: '3.3.5' })),
    (e) => e.errors.some((m) => m.includes('simplifiedCode'))
  )
  assert.throws(
    () => parseWorkerInput(makePayload({ underwritingType: 'standard', grade: 'standard', recommendedPlan: '3.3.5', simplifiedCode: '3.3.5' })),
    (e) => e.errors.some((m) => m.includes('underwritingType=standard'))
  )
  assert.throws(
    () => parseWorkerInput(makePayload({ underwritingType: 'referral', grade: 'referral', recommendedPlan: 'standard', simplifiedCode: null })),
    (e) => e.errors.some((m) => m.includes('referral'))
  )
  // 실제 조회 모드에서는 생년월일·성별 필수
  assert.throws(
    () => parseWorkerInput(makePayload(), { requireCustomer: true }),
    (e) => e instanceof InputValidationError && e.errors.length === 2
  )
  // 잘못된 성별·생년월일
  assert.throws(
    () => parseWorkerInput({ ...makePayload(), customer: { birthDate: '1990-99-99', gender: 'unknown' } }),
    (e) => e.errors.some((m) => m.includes('birthDate')) && e.errors.some((m) => m.includes('gender'))
  )
})

// ── 4) 플랜 매핑 ────────────────────────────────────────────────────────────
test('planMapper: 6개 플랜 → lifefire/fire · 플랜 순서 유지', () => {
  assert.deepEqual(ALL_PLAN_CODES, ['driver', 'comprehensive', 'surgery', 'cancer', 'nursing', 'dental'])
  const profiles = buildLookupProfiles({
    underwritingType: 'standard',
    gradeLabel: '건강체(표준체)',
    recommendedPlan: 'standard',
    simplifiedCode: null,
    requestedPlans: ['surgery', 'driver', 'dental', 'surgery', 'comprehensive', 'cancer', 'nursing']
  })
  assert.deepEqual(profiles.map((p) => p.planCode), ['driver', 'comprehensive', 'surgery', 'cancer', 'nursing', 'dental'])
  for (const p of profiles) {
    const map = BOJANG_PLAN_MAP[p.planCode]
    assert.equal(p.mode, map.mode)
    assert.equal(p.mode, p.planCode === 'driver' ? 'fire' : 'lifefire')
    assert.equal(p.searchKeyword, map.baseKeyword)
    assert.ok(!p.searchKeyword.includes('간편'))
    assert.equal(p.lookupRecommended, true)
    assert.equal(p.simplifiedCode, null)
    assert.equal(p.lookbackYears, null)
  }
  const lines = summarizeProfiles(profiles)
  assert.equal(lines.length, 6)
  assert.ok(lines[0].includes('[driver]') && lines[0].includes('mode=fire'))
})

test('planMapper: 간편(3.x.5) 검색어·고지기간 · referral/unknown 자동조회 보류', () => {
  const only = ['cancer']
  const p355 = buildLookupProfiles({ underwritingType: 'simplified', gradeLabel: '초경증·장기 간편', recommendedPlan: '3.5.5', simplifiedCode: '3.5.5', requestedPlans: only })
  assert.equal(p355[0].searchKeyword, '암보험 간편')
  assert.equal(p355[0].simplifiedCode, '3.5.5')
  assert.equal(p355[0].lookbackYears, 5)
  assert.equal(p355[0].lookupRecommended, true)

  assert.equal(lookbackYearsFromCode('3.10.5'), 10)
  assert.equal(lookbackYearsFromCode('3.1.5'), 1)
  assert.equal(lookbackYearsFromCode('3.0.5'), 0)
  assert.equal(lookbackYearsFromCode(null), null)
  const p305 = buildLookupProfiles({ underwritingType: 'simplified', recommendedPlan: '3.0.5', simplifiedCode: '3.0.5', requestedPlans: ['driver'] })
  assert.equal(p305[0].lookbackYears, 0)
  assert.equal(p305[0].lookupRecommended, true)
  assert.ok(p305[0].notes.some((n) => n.includes('입원·수술 문항 없음')))

  // 3.0.5 페이로드도 검증을 통과한다
  const parsed305 = parseWorkerInput(makePayload({
    recommendedPlan: '3.0.5',
    simplifiedCode: '3.0.5',
    lookback: { recentMonths: 3, historyYears: 0, majorYears: 5 }
  }))
  assert.equal(parsed305.uwClass.simplifiedCode, '3.0.5')
  assert.equal(parsed305.uwClass.lookback.historyYears, 0)
  const p3105 = buildLookupProfiles({ underwritingType: 'simplified', recommendedPlan: '3.10.5', simplifiedCode: '3.10.5', requestedPlans: ['nursing'] })
  assert.equal(p3105[0].searchKeyword, '간병보험 간편')
  assert.equal(p3105[0].lookbackYears, 10)

  const ref = buildLookupProfiles({ underwritingType: 'referral', gradeLabel: '사전심사·확인 필요', recommendedPlan: 'referral', simplifiedCode: null, requestedPlans: ['driver'] })
  assert.equal(ref[0].lookupRecommended, false)
  assert.ok(ref[0].notes.some((n) => n.includes('보류')))

  const unk = buildLookupProfiles({ underwritingType: 'unknown', gradeLabel: '판정 보류', recommendedPlan: 'unknown', simplifiedCode: null, requestedPlans: ['cancer'] })
  assert.equal(unk[0].lookupRecommended, false)

  // PR #1 페이로드에서 바로
  const fromPayload = buildProfilesFromPayload(makePayload({ requestedPlans: ['driver', 'cancer'] }))
  assert.deepEqual(fromPayload.map((p) => p.planCode), ['driver', 'cancer'])
  assert.equal(fromPayload[0].mode, 'fire')
  assert.equal(fromPayload[1].searchKeyword, '암보험 간편')
})

// ── 5) 셀렉터 설정 ──────────────────────────────────────────────────────────
test('selectorConfig: 기본값은 추측 셀렉터 없음(null) · 기록 파일 병합 · 빠진 목록', async () => {
  const baseDir = join(bundleDir, 'sel')
  const cfg = loadConfig({ BOJANG_SELECTORS_PATH: join(baseDir, 'bojang-selectors.json') }, { baseDir })
  const sel = defaultSelectorConfig(cfg)
  assert.equal(sel.verified, false)
  assert.equal(sel.login.idInput, null)
  assert.equal(sel.search.keywordInput, null)
  assert.equal(sel.jwt.path, '/Common/mmlfcpjwt')
  assert.equal(sel.spa.url, 'https://mmlfcp3.ohmymanager.com/index.html')
  assert.deepEqual(missingLoginSelectors(sel), ['login.idInput', 'login.pwInput', 'login.submitButton'])
  assert.deepEqual(missingSearchSelectors(sel), ['search.keywordInput', 'search.searchButton', 'search.resultRow'])
  assert.equal(isSearchReady(sel), false)

  // 파일 없음 → 기본값 + 경고 없음
  const none = loadSelectorConfig(cfg)
  assert.equal(none.warning, null)
  assert.equal(none.selectors.login.idInput, null)

  // 기록 파일 병합
  const { mkdir } = await import('node:fs/promises')
  await mkdir(baseDir, { recursive: true })
  await writeFile(
    cfg.selectorsPath,
    JSON.stringify({
      verified: true,
      login: { idInput: '#id', pwInput: '#pw', submitButton: '#go' },
      jwt: { tokenPaths: ['data.jwt'] },
      search: { keywordInput: '#q', searchButton: '#search', resultRow: '.row' }
    }),
    'utf8'
  )
  const loaded = loadSelectorConfig(cfg)
  assert.equal(loaded.warning, null)
  assert.equal(loaded.selectors.verified, true)
  assert.equal(loaded.selectors.login.idInput, '#id')
  assert.deepEqual(loaded.selectors.jwt.tokenPaths, ['data.jwt'])
  assert.equal(isSearchReady(loaded.selectors), true)
  assert.deepEqual(missingLoginSelectors(loaded.selectors), [])

  // 깨진 JSON → 기본값 + 경고
  await writeFile(cfg.selectorsPath, '{broken', 'utf8')
  const broken = loadSelectorConfig(cfg)
  assert.ok(broken.warning)
  assert.equal(broken.selectors.login.idInput, null)

  // 알 수 없는 값은 무시
  const merged = mergeSelectorConfig(sel, { login: { idInput: 123 }, search: null })
  assert.equal(merged.login.idInput, null)
})

// ── 6) 레이트 리미터 ────────────────────────────────────────────────────────
test('rateLimit: 최소 간격 대기 · 요청 상한 초과 시 중단', async () => {
  let t = 0
  const limiter = createRateLimiter({ minIntervalMs: 1000, maxRequests: 2, now: () => t, sleep: async (ms) => { t += ms } })
  assert.equal(await limiter.schedule(), 0)
  t += 100
  assert.equal(await limiter.schedule(), 900)
  assert.equal(limiter.count, 2)
  await assert.rejects(() => limiter.schedule(), (e) => e instanceof RateLimitExceededError)

  const cfg = loadConfig({ REQUEST_MIN_INTERVAL_MS: '1500', MAX_REQUESTS_PER_RUN: '4', BOJANG_LOGIN_WAIT_MS: '10000', BOJANG_LOGIN_POLL_MS: '2000' }, { baseDir: join(bundleDir, 'rl') })
  const runLimiter = createRunRateLimiter(cfg)
  assert.equal(runLimiter.minIntervalMs, 1500)
  // 조회 상한 4 + 로그인 대기 폴링 5
  assert.equal(runLimiter.maxRequests, 9)
})

// ── 7) 포털 헬퍼 · 로그인 확인 ──────────────────────────────────────────────
test('portalClient 헬퍼: buildSpaUrl · extractJwtToken · redactUrl · timestamp', () => {
  const u = buildSpaUrl('https://mmlfcp3.ohmymanager.com/index.html', FAKE_JWT, 'fire', 'WEB')
  const parsed = new URL(u)
  assert.equal(parsed.searchParams.get('token'), FAKE_JWT)
  assert.equal(parsed.searchParams.get('path'), 'fire')
  assert.equal(parsed.searchParams.get('device'), 'WEB')
  assert.ok(!redactUrl(u).includes(FAKE_JWT))

  assert.equal(looksLikeJwt(FAKE_JWT), true)
  assert.equal(looksLikeJwt('short'), false)
  assert.equal(extractJwtToken({ token: FAKE_JWT }, ['token'])?.path, 'token')
  assert.equal(extractJwtToken({ data: { token: FAKE_JWT } }, ['token', 'data.token'])?.path, 'data.token')
  assert.equal(extractJwtToken(JSON.stringify({ jwt: FAKE_JWT }), ['token', 'jwt'])?.token, FAKE_JWT)
  assert.equal(extractJwtToken({ token: 'not-a-jwt' }, ['token']), null)
  assert.equal(extractJwtToken('plain text', ['token']), null)
  assert.equal(extractJwtToken({ result: { authToken: FAKE_JWT } }, ['token']), null) // 깊은 임의 키는 탐색 안 함

  const cfgLike = { portalUrl: 'https://samsung.bojang114.com' }
  const sel = defaultSelectorConfig()
  assert.equal(resolveLoginUrl(cfgLike, sel), 'https://samsung.bojang114.com')
  assert.equal(resolveLoginUrl(cfgLike, mergeSelectorConfig(sel, { login: { urlPath: '/login' } })), 'https://samsung.bojang114.com/login')
  assert.equal(timestampForFile(new Date(2026, 11, 24, 9, 5, 7)), '20261224_090507')
})

test('verifyLogin: 로그인 → JWT → SPA 진입 → 캡처·요약 저장, 토큰은 로그·요약에 남지 않음', async () => {
  const baseDir = join(bundleDir, 'verify-ok')
  const outDir = join(baseDir, 'out')
  const cfg = loadConfig({ BOJANG_LOGIN_WAIT_MS: '50', BOJANG_LOGIN_POLL_MS: '10' }, { baseDir })
  const sel = defaultSelectorConfig(cfg)
  const logger = createLogger({ prefix: 't' })
  const driver = makeFakeDriver()
  const fixed = new Date(2026, 11, 24, 12, 0, 0)
  const res = await verifyLogin(cfg, sel, logger, driver, { outDir, now: () => fixed, sleep: async () => {} })

  assert.equal(res.ok, true)
  assert.equal(res.stage, 'done')
  assert.equal(driver.calls.openPortal, 1)
  assert.equal(driver.calls.issueJwt, 1)
  assert.equal(driver.calls.openSpa.length, 1)
  assert.ok(driver.calls.openSpa[0].includes(`token=${FAKE_JWT}`)) // 실제 SPA 진입에는 토큰 필요
  assert.ok(driver.calls.openSpa[0].includes('path=lifefire'))
  assert.ok(driver.calls.openSpa[0].includes('device=WEB'))
  assert.equal(driver.calls.capture.length, 1)

  assert.equal(res.summary.ok, true)
  assert.equal(res.summary.jwt.issued, true)
  assert.equal(res.summary.jwt.length, FAKE_JWT.length)
  assert.ok(!res.summary.spaUrl.includes(FAKE_JWT))
  assert.ok(!res.summary.page.finalUrl.includes(FAKE_JWT))
  assert.ok(existsSync(res.summaryPath))
  const fileText = await readFile(res.summaryPath, 'utf8')
  assert.ok(!fileText.includes(FAKE_JWT))
  assert.ok(!logger.lines.join('\n').includes(FAKE_JWT))
  assert.ok(logger.lines.join('\n').includes('[JWT'))
  const saved = JSON.parse(fileText)
  assert.equal(saved.ok, true)
  assert.equal(saved.schema, 'sj-os.bojang114-login-check.v1')
})

test('verifyLogin: JWT 실패 → login 단계 실패(재시도 상한만큼 확인) · 자동 로그인 비밀번호 비노출', async () => {
  const baseDir = join(bundleDir, 'verify-fail')
  const outDir = join(baseDir, 'out')
  const cfg = loadConfig(
    { BOJANG_LOGIN_WAIT_MS: '50', BOJANG_LOGIN_POLL_MS: '10', BOJANG_MANUAL_LOGIN: 'false', BOJANG_USER_ID: 'tester123', BOJANG_USER_PW: 'sup3r-secret-pw' },
    { baseDir }
  )
  const sel = defaultSelectorConfig(cfg)
  const logger = createLogger({ prefix: 't' })
  const driver = makeFakeDriver({ hasAutoLogin: true, jwt: { ok: false, status: 401, error: 'HTTP 401' } })
  const res = await verifyLogin(cfg, sel, logger, driver, { outDir, now: () => new Date(2026, 11, 24, 12, 0, 0), sleep: async () => {} })

  assert.equal(res.ok, false)
  assert.equal(res.stage, 'login')
  assert.equal(driver.calls.issueJwt, 5) // ceil(50/10)
  assert.equal(res.summary.jwt.issued, false)
  assert.equal(res.summary.autoLoginAttempted, true)
  assert.equal(driver.calls.autoLogin.length, 1)
  assert.equal(driver.calls.autoLogin[0].id, 'tester123')
  assert.ok(!logger.lines.join('\n').includes('sup3r-secret-pw'))
  assert.ok(!logger.lines.join('\n').includes('tester123'))
  assert.ok(existsSync(res.summaryPath))
  assert.ok(!(await readFile(res.summaryPath, 'utf8')).includes('sup3r-secret-pw'))
})

test('verifyLogin: 포털 열기 실패 → portal-open 단계', async () => {
  const baseDir = join(bundleDir, 'verify-open-fail')
  const cfg = loadConfig({ BOJANG_LOGIN_WAIT_MS: '10', BOJANG_LOGIN_POLL_MS: '5' }, { baseDir })
  const logger = createLogger({ prefix: 't' })
  const driver = makeFakeDriver({ failOpen: true })
  const res = await verifyLogin(cfg, defaultSelectorConfig(cfg), logger, driver, { outDir: join(baseDir, 'out'), now: () => new Date(2026, 11, 24, 12, 0, 0), sleep: async () => {} })
  assert.equal(res.ok, false)
  assert.equal(res.stage, 'portal-open')
  assert.equal(driver.calls.issueJwt, 0)
})

// ── 8) 실제 조회 뼈대 ───────────────────────────────────────────────────────
test('lookupOnce: 검색 셀렉터 미기록 → 추측 클릭 없이 not_recorded(ADAPTER_NOT_RECORDED)', async () => {
  const baseDir = join(bundleDir, 'lookup-not-ready')
  const outDir = join(baseDir, 'out')
  const cfg = loadConfig({ BOJANG_LOGIN_WAIT_MS: '50', BOJANG_LOGIN_POLL_MS: '10' }, { baseDir })
  const sel = defaultSelectorConfig(cfg)
  const logger = createLogger({ prefix: 't' })
  const driver = makeFakeDriver()
  const input = parseWorkerInput({ ...makePayload(), customer: { birthDate: '1990-04-19', gender: 'male' } })
  const profiles = buildLookupProfiles(input.uwClass)
  const res = await lookupOnce(cfg, sel, input, profiles, logger, driver, { outDir, now: () => new Date(2026, 11, 24, 12, 0, 0), sleep: async () => {} })

  assert.equal(res.ok, false)
  assert.equal(res.reason, 'ADAPTER_NOT_RECORDED')
  assert.equal(res.results.length, 2)
  for (const r of res.results) {
    assert.equal(r.status, 'not_recorded')
    assert.equal(r.rows.length, 0)
  }
  assert.equal(driver.calls.search.length, 0) // 추측 검색 안 함
  assert.equal(driver.calls.openSpa.length, 0)
  assert.ok(existsSync(res.resultPath))
  const text = await readFile(res.resultPath, 'utf8')
  assert.ok(!text.includes(FAKE_JWT))
  assert.ok(!text.includes('1990-04-19')) // 생년월일 원문 대신 출생연도만
  assert.equal(JSON.parse(text).schema, 'sj-os.bojang114-lookup-result.v1')
})

test('lookupOnce: 검색 셀렉터 기록 시 플랜 모드(fire/lifefire)·검색어로 조회, referral 은 건너뜀', async () => {
  const baseDir = join(bundleDir, 'lookup-ready')
  const outDir = join(baseDir, 'out')
  const cfg = loadConfig({ BOJANG_LOGIN_WAIT_MS: '50', BOJANG_LOGIN_POLL_MS: '10' }, { baseDir })
  const sel = mergeSelectorConfig(defaultSelectorConfig(cfg), {
    verified: true,
    login: { idInput: '#id', pwInput: '#pw', submitButton: '#go' },
    search: { keywordInput: '#q', searchButton: '#search', resultRow: '.row', resultCompany: '.co', resultProduct: '.name', resultPremium: '.price' }
  })
  const logger = createLogger({ prefix: 't' })
  const driver = makeFakeDriver()
  const input = parseWorkerInput({ ...makePayload({ requestedPlans: ['driver', 'cancer'] }), customer: { birthDate: '1990-04-19', gender: 'male' } })
  const profiles = buildLookupProfiles(input.uwClass)
  const res = await lookupOnce(cfg, sel, input, profiles, logger, driver, { outDir, now: () => new Date(2026, 11, 24, 12, 0, 0), sleep: async () => {} })

  assert.equal(res.ok, true)
  assert.equal(res.reason, 'OK')
  assert.deepEqual(driver.calls.search, ['운전자보험 간편', '암보험 간편'])
  assert.equal(driver.calls.openSpa.length, 2)
  assert.ok(driver.calls.openSpa[0].includes('path=fire'))
  assert.ok(driver.calls.openSpa[1].includes('path=lifefire'))
  for (const url of driver.calls.openSpa) assert.ok(url.includes(`token=${FAKE_JWT}`))
  assert.equal(driver.calls.capture.length, 1) // 첫 결과만 캡처
  assert.equal(res.results[0].status, 'ok')
  assert.equal(res.results[0].rows[0].company, '테스트보험')
  assert.ok(!logger.lines.join('\n').includes(FAKE_JWT))

  // referral 은 자동 조회 보류
  const referralInput = parseWorkerInput({
    ...makePayload({ underwritingType: 'referral', grade: 'referral', gradeLabel: '사전심사·확인 필요', recommendedPlan: 'referral', simplifiedCode: null, requestedPlans: ['driver'] }),
    customer: { birthDate: '1990-04-19', gender: 'male' }
  })
  const driver2 = makeFakeDriver()
  const res2 = await lookupOnce(cfg, sel, referralInput, buildLookupProfiles(referralInput.uwClass), logger, driver2, { outDir, now: () => new Date(2026, 11, 24, 12, 0, 0), sleep: async () => {} })
  assert.equal(res2.results[0].status, 'skipped')
  assert.equal(driver2.calls.search.length, 0)
  assert.equal(res2.ok, true)
})

// ── 9) CLI DRY_RUN ──────────────────────────────────────────────────────────
test('CLI parseCliArgs · buildDryRunPreview', () => {
  assert.deepEqual(parseCliArgs(['--verify-login', '--verbose']), { help: false, verifyLogin: true, inputPath: null, dryRunFlag: false, verbose: true })
  assert.deepEqual(parseCliArgs(['--input', 'a.json', '--dry-run']), { help: false, verifyLogin: false, inputPath: 'a.json', dryRunFlag: true, verbose: false })
  assert.equal(parseCliArgs(['--input=b.json']).inputPath, 'b.json')
  assert.equal(parseCliArgs(['c.json']).inputPath, 'c.json')
  assert.equal(parseCliArgs(['--help']).help, true)

  const baseDir = join(bundleDir, 'preview')
  const cfg = loadConfig({}, { baseDir })
  const sel = defaultSelectorConfig(cfg)
  const input = parseWorkerInput({ ...makePayload(), customer: { birthDate: '1990-04-19', gender: 'male' } })
  const preview = buildDryRunPreview(cfg, input, buildLookupProfiles(input.uwClass), sel, new Date(2026, 11, 24, 12, 0, 0))
  assert.equal(preview.schema, 'sj-os.bojang114-dryrun-preview.v1')
  assert.equal(preview.dryRun, true)
  assert.equal(preview.portalUrl, 'https://samsung.bojang114.com')
  assert.equal(preview.profiles.length, 2)
  assert.equal(preview.selectors.autoLoginReady, false)
  assert.equal(preview.selectors.searchReady, false)
  assert.ok(preview.steps.some((s) => s.includes('/Common/mmlfcpjwt')))
})

test('CLI --input DRY_RUN: 브라우저 없이 미리보기 저장 · 잘못된 입력은 종료 코드 1', async () => {
  const baseDir = join(bundleDir, 'cli-dry')
  const inputPath = join(baseDir, 'uw-class.json')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(baseDir, { recursive: true })
  await writeFile(inputPath, JSON.stringify({ ...makePayload(), customer: { birthDate: '1990-04-19', gender: 'male' } }), 'utf8')

  const out = []
  const err = []
  const fixed = new Date(2026, 11, 24, 12, 0, 0)
  const code = await runCli(['--input', inputPath, '--dry-run'], {
    baseDir,
    env: { BOJANG_PORTAL_URL: 'https://samsung.bojang114.com' },
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    now: () => fixed
  })
  assert.equal(code, 0, err.join('\n'))
  const outFiles = await readdir(join(baseDir, 'out'))
  assert.equal(outFiles.length, 1)
  assert.ok(outFiles[0].startsWith('dryrun-preview-'))
  const preview = JSON.parse(await readFile(join(baseDir, 'out', outFiles[0]), 'utf8'))
  assert.equal(preview.dryRun, true)
  assert.deepEqual(preview.profiles.map((p) => p.planCode), ['driver', 'cancer'])
  assert.ok(out.join('\n').includes('DRY_RUN=true'))
  assert.ok(existsSync(join(baseDir, 'logs')))

  // 주민번호가 있으면 거부 (종료 코드 1)
  const badPath = join(baseDir, 'bad.json')
  await writeFile(badPath, JSON.stringify({ ...makePayload(), customer: { birthDate: '1990-04-19', gender: 'male', memo: '900101-1234567' } }), 'utf8')
  const err2 = []
  const code2 = await runCli(['--input', badPath, '--dry-run'], { baseDir, env: {}, io: { out: (l) => err2.push(l), err: (l) => err2.push(l) }, now: () => fixed })
  assert.equal(code2, 1)
  assert.ok(err2.join('\n').includes('주민등록번호'))

  // 실제 조회 모드(DRY_RUN=false)인데 고객정보 없음 → 브라우저 열기 전에 종료 코드 1
  const noCustomerPath = join(baseDir, 'nocustomer.json')
  await writeFile(noCustomerPath, JSON.stringify(makePayload()), 'utf8')
  const err3 = []
  const code3 = await runCli(['--input', noCustomerPath], { baseDir, env: { DRY_RUN: 'false' }, io: { out: (l) => err3.push(l), err: (l) => err3.push(l) }, now: () => fixed })
  assert.equal(code3, 1)
  assert.ok(err3.join('\n').includes('birthDate'))

  assert.equal(await runCli(['--help'], { baseDir, env: {}, io: { out: () => {}, err: () => {} } }), 0)
  assert.equal(await runCli([], { baseDir, env: {}, io: { out: () => {}, err: () => {} } }), 1)
  assert.equal(await runCli(['--verify-login', '--input', inputPath], { baseDir, env: {}, io: { out: () => {}, err: () => {} } }), 1)
})
