import { resolve } from 'node:path'
import { loadConfig, loadDotEnvFile } from './config'
import { connectSjClient, explainStaffLoginFailure } from './sjClient'
import { maskSensitive } from './logger'
import { ENFAX_OTP_FUNCTION_NAME } from '../../../src/shared/insurance/enfaxOtpRelay'

/**
 * 엔팩스 OTP 릴레이 기기 토큰 발급 — `npm run enfax-otp-token`
 *
 * MacroDroid 가 문자를 보낼 때 함께 보내는 토큰을 **직원 본인 계정으로 1회** 발급한다.
 *  - .env 의 SJ_STAFF_PHONE / SJ_STAFF_PASSWORD 로 로그인한 뒤 엣지 함수(ingest-enfax-otp)에
 *    { action: "issue" } 를 보낸다. 서버에는 sha256 해시만 남고, 응답으로 이 토큰이 **한 번만** 보인다.
 *  - 다시 실행하면 새 토큰이 나오고 이전 토큰은 즉시 쓸 수 없다(폰 MacroDroid 설정을 새 값으로 바꾸면 된다).
 *  - 이 토큰은 '엔팩스 인증번호 문자를 보낼 수 있는 권한'만 가진다(로그인·조회·발송 권한 없음).
 *  - 토큰은 화면에만 보여 준다 — 워커 로그 파일에는 남기지 않는다.
 *
 * 실행: workers/kb-automation 에서 `npm run enfax-otp-token`
 *   1) 워커 빌드가 먼저 돌고(scripts/build.mjs) dist/enfax-otp-token.js 가 실행된다.
 *   2) 나온 토큰(`<직원ID>:<비밀값>`)을 폰 MacroDroid HTTP 요청의 token 값에 넣는다.
 */
async function main(): Promise<void> {
  const baseDir = resolve(__dirname, '..')
  loadDotEnvFile(resolve(baseDir, '.env'))
  const cfg = loadConfig(process.env, { baseDir })

  if ((!cfg.staffPhone && !cfg.staffEmail) || !cfg.staffPassword) {
    console.error(
      '먼저 workers/kb-automation/.env 에 SJ_STAFF_PHONE · SJ_STAFF_PASSWORD(SJ-OS 직원 계정)를 적어 주세요.'
    )
    process.exitCode = 2
    return
  }

  console.log('SJ-OS 계정으로 로그인해 엔팩스 OTP 릴레이 기기 토큰을 발급합니다…')
  let connected: Awaited<ReturnType<typeof connectSjClient>>
  try {
    connected = await connectSjClient({
      supabaseUrl: cfg.supabaseUrl,
      supabaseAnonKey: cfg.supabaseAnonKey,
      staffPhone: cfg.staffPhone,
      staffEmail: cfg.staffEmail,
      staffPassword: cfg.staffPassword,
      dryRun: cfg.dryRun,
      login: true,
      logger: {
        info: (m) => console.log(m),
        warn: (m) => console.warn(m),
        error: (m) => console.error(m)
      }
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error(`로그인 실패: ${maskSensitive(msg)}`)
    if (/암호|비밀번호|로그인/.test(msg)) console.error(explainStaffLoginFailure(null, cfg.staffPassword))
    process.exitCode = 3
    return
  }
  if (!connected.userId || !connected.accessToken) {
    console.error('로그인은 됐지만 토큰 발급에 필요한 세션(직원 ID · access token)을 받지 못했습니다.')
    process.exitCode = 3
    return
  }

  const url = `${cfg.supabaseUrl.replace(/\/+$/, '')}/functions/v1/${ENFAX_OTP_FUNCTION_NAME}`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${connected.accessToken}`
      },
      body: JSON.stringify({ action: 'issue' }),
      signal: AbortSignal.timeout(20000)
    })
  } catch (e) {
    console.error(`토큰 발급 요청 실패: ${e instanceof Error ? e.message : String(e)}`)
    console.error('엣지 함수 ingest-enfax-otp 가 배포됐는지 확인해 주세요.')
    process.exitCode = 4
    return
  }

  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; token?: string; reason?: string; note?: string }
  if (!res.ok || !body.ok || !body.token) {
    console.error(`토큰을 받지 못했습니다 (HTTP ${res.status} · ${body.reason ?? '알 수 없는 이유'}).`)
    if (body.reason === 'bad_token') console.error('로그인 세션이 만료됐을 수 있습니다 — 다시 실행해 주세요.')
    process.exitCode = 4
    return
  }

  console.log('')
  console.log('──────────────────────────────────────────────────────────')
  console.log('MacroDroid 에 넣을 기기 토큰 (지금 한 번만 보입니다):')
  console.log('')
  console.log(`  ${body.token}`)
  console.log('')
  console.log('폰 MacroDroid → 매크로 → HTTP 요청 → 본문(JSON) 의 token 값에 위 문자열을 그대로 붙여넣으세요.')
  console.log('예: { "text": "{sms_message}", "token": "' + body.token + '" }')
  console.log(`직원 ID: ${connected.userId}`)
  console.log('다시 실행하면 이전 토큰은 즉시 무효가 됩니다(폰 설정도 새 값으로 바꿔 주세요).')
  console.log('──────────────────────────────────────────────────────────')
}

main().catch((e) => {
  console.error(`치명 오류: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
  process.exitCode = 1
})
