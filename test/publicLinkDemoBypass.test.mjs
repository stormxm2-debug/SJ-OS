/**
 * 고객 공개 링크는 이 기기의 데모 모드(localStorage.sj_demo_mode='1')에 막히면 안 된다.
 *  - supabaseClient: getSupabaseConfigStatus / getFunctionsBaseUrl / initSupabaseClient 의 { ignoreDemo: true }
 *  - hiraUploadService 공개 호출(publicCall) · uploadHiraFileToSignedUrl 이 ignoreDemo 경로를 쓰는지
 *  - healthRecordService 공개 호출(health-record-public)도 같은 경로를 쓰는지
 * 실행: node --test test/publicLinkDemoBypass.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ── 1) 실제 supabaseClient (웹 빌드 기본값: 내장 SJ 서버 주소) ───────────────────
const realBundle = await build({
  stdin: {
    contents: `export * from './src/renderer/src/services/commercial/supabaseClient.ts'`,
    resolveDir: root,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  alias: { '@shared': resolve(root, 'src/shared') },
  define: { __SJ_WEB_BUILD__: 'true', __SJ_OTHER_BRAND_BUILD__: 'false' },
  plugins: [
    {
      name: 'stub-supabase-js',
      setup(b) {
        b.onResolve({ filter: /^@supabase\/supabase-js$/ }, () => ({ path: 'supabase-js', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          loader: 'js',
          contents: `
            export function createClient(url, key, opts) {
              globalThis.__createClientCalls.push({ url, key, opts })
              return { stub: true, url, key }
            }
          `
        }))
      }
    }
  ]
})
const dir = await mkdtemp(join(tmpdir(), 'sj-demo-bypass-'))
const realFile = join(dir, 'supabaseClient.mjs')
await writeFile(realFile, realBundle.outputFiles[0].text, 'utf8')

const real = await import(realFile)

function mockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  }
}

test('데모 모드가 꺼져 있으면 공개 링크가 실제 서버 설정을 그대로 쓴다', () => {
  mockLocalStorage({})
  assert.equal(real.isDemoMode(), false)
  const status = real.getSupabaseConfigStatus()
  assert.equal(status.isConfigured, true)
  assert.ok(status.url && status.url.startsWith('https://'))
  assert.equal(real.getFunctionsBaseUrl(), `${status.url}/functions/v1`)
})

test('데모 모드(sj_demo_mode=1)에서는 기본 조회가 기존처럼 막히고, ignoreDemo:true 만 실서버 설정을 돌려준다', async () => {
  mockLocalStorage({ sj_demo_mode: '1' })
  assert.equal(real.isDemoMode(), true)
  // 기존 동작(데모 모드) — 직원 화면은 그대로 로컬 목으로 동작해야 한다
  const demoStatus = real.getSupabaseConfigStatus()
  assert.equal(demoStatus.isConfigured, false)
  assert.equal(demoStatus.url, undefined)
  assert.equal(real.getFunctionsBaseUrl(), undefined)
  assert.equal(await real.initSupabaseClient(), null, '데모 모드 기본 초기화는 null (기존 동작 유지)')

  // ignoreDemo — 고객 공개 링크는 데모 플래그를 무시하고 실서버 주소·설정을 얻는다
  const pub = real.getSupabaseConfigStatus({ ignoreDemo: true })
  assert.equal(pub.isConfigured, true)
  assert.ok(pub.url && pub.url.startsWith('https://'))
  assert.equal(pub.anonKeyConfigured, true)
  const base = real.getFunctionsBaseUrl({ ignoreDemo: true })
  assert.equal(base, `${pub.url}/functions/v1`)
  // getFunctionsBaseUrl({ignoreDemo:true}) 뒤에도 데모 모드 기본 조회는 그대로 막혀 있어야 한다(전역 상태 오염 없음)
  assert.equal(real.getFunctionsBaseUrl(), undefined)

  // initTried 캐시(위에서 null 로 끝난 시도)를 우회해 실제 클라이언트를 만든다
  globalThis.__createClientCalls = []
  const client = await real.initSupabaseClient({ ignoreDemo: true })
  assert.ok(client && client.stub === true, 'ignoreDemo 초기화는 실서버 클라이언트를 반환')
  assert.equal(globalThis.__createClientCalls.length, 1)
  assert.equal(globalThis.__createClientCalls[0].url, pub.url)
  assert.ok(globalThis.__createClientCalls[0].key)
  // 다시 부르면 같은 클라이언트를 재사용(중복 생성 없음)
  const again = await real.initSupabaseClient({ ignoreDemo: true })
  assert.equal(again, client)
  assert.equal(globalThis.__createClientCalls.length, 1)
})

// ── 2) 공개 링크 서비스가 실제로 { ignoreDemo: true } 를 넘기는지 ────────────────
const optsBundle = await build({
  stdin: {
    contents: `
      export * as hira from './src/renderer/src/services/health-record/hiraUploadService.ts'
      export * as hr from './src/renderer/src/services/commercial/healthRecordService.ts'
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
  },
  plugins: [
    {
      name: 'stub-supabase-client',
      setup(b) {
        b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'client', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          loader: 'js',
          contents: `
            export function getFunctionsBaseUrl(opts) { globalThis.__svcCalls.push(['base', opts]); return 'https://stub.local/functions/v1' }
            export function getSupabaseAnonKey() { return 'anon-key' }
            export function getSupabaseClient() { return null }
            export async function initSupabaseClient(opts) {
              globalThis.__svcCalls.push(['init', opts])
              return { storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) } }
            }
          `
        }))
      }
    }
  ]
})
const optsFile = join(dir, 'services.mjs')
await writeFile(optsFile, optsBundle.outputFiles[0].text, 'utf8')
const svc = await import(optsFile)

test('hiraUploadService 공개 호출·업로드가 ignoreDemo:true 로 서버를 찾는다', async () => {
  globalThis.__svcCalls = []
  const fetches = []
  globalThis.fetch = async (url, init) => {
    fetches.push(String(url))
    return { status: 200, json: async () => ({ ok: true, customerName: '홍길동' }) }
  }
  const info = await svc.hira.hiraUploadInfo('11111111-2222-4333-8444-555555555555', 'tok')
  assert.equal(info.ok, true)
  assert.equal(fetches.at(-1), 'https://stub.local/functions/v1/health-upload-public')
  assert.deepEqual(globalThis.__svcCalls[0], ['base', { ignoreDemo: true }])

  const up = await svc.hira.uploadHiraFileToSignedUrl('p', 't', { type: 'application/pdf', name: 'a.pdf' }, 'application/pdf')
  assert.equal(up.ok, true)
  assert.deepEqual(globalThis.__svcCalls[1], ['init', { ignoreDemo: true }])
})

test('healthRecordService 공개 호출(health-record-public)도 ignoreDemo:true 를 쓴다', async () => {
  globalThis.__svcCalls = []
  const fetches = []
  globalThis.fetch = async (url) => {
    fetches.push(String(url))
    return { status: 200, json: async () => ({ ok: true }) }
  }
  await svc.hr.publicHrInfo('11111111-2222-4333-8444-555555555555', 'tok')
  assert.equal(fetches.at(-1), 'https://stub.local/functions/v1/health-record-public')
  assert.deepEqual(globalThis.__svcCalls[0], ['base', { ignoreDemo: true }])
})

test('소스 불변식 — 공개 링크 호출부에 ignoreDemo:true 가 남아 있다', async () => {
  const client = await readFile(join(root, 'src/renderer/src/services/commercial/supabaseClient.ts'), 'utf8')
  assert.ok(client.includes('ignoreDemo?: boolean'))
  assert.ok(client.includes('if (!opts.ignoreDemo && isDemoMode())'))
  const hira = await readFile(join(root, 'src/renderer/src/services/health-record/hiraUploadService.ts'), 'utf8')
  assert.ok(hira.includes('getFunctionsBaseUrl({ ignoreDemo: true })'))
  assert.ok(hira.includes('initSupabaseClient({ ignoreDemo: true })'))
  const hr = await readFile(join(root, 'src/renderer/src/services/commercial/healthRecordService.ts'), 'utf8')
  assert.ok(hr.includes('getFunctionsBaseUrl({ ignoreDemo: true })'))
})
