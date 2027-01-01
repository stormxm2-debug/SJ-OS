import { resolve } from 'node:path'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fillStaticNotices } from './src/shared/legal/staticNotices'

/**
 * Emits `version.json` with a unique id per build. The running app polls this file
 * (src/renderer/src/services/system/appUpdate.ts) and reloads itself when a new
 * deploy lands — this is how phones auto-update without a service worker.
 */
function buildVersionPlugin(): Plugin {
  return {
    name: 'sj-build-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId: `${Date.now()}`, builtAt: new Date().toISOString() })
      })
    }
  }
}

/**
 * 회사별 배포(브랜드) — 빌드 결과의 정적 파일을 그 회사 것으로 바꾼다.
 *
 * VITE_BRAND_ID 가 없거나 'sj' 면 아무것도 하지 않는다(SJ INVEST 그대로).
 * 다른 회사면:
 *  - index.html 제목, manifest(홈 화면 앱 이름), 백화면 복구 화면의 회사 이름을 바꾸고
 *  - brands/<id>/ 폴더의 파일을 dist/brand/ 로 복사하고, icon-512.png 가 있으면 앱 아이콘으로 쓴다
 *  - SJ 전용 주소 이동 스크립트(host-redirect.js)는 비운다
 */
function brandAssetsPlugin(): Plugin {
  const id = (process.env.VITE_BRAND_ID ?? '').trim()
  const name = (process.env.VITE_BRAND_NAME ?? '').trim() || id
  return {
    name: 'sj-brand-assets',
    apply: 'build',
    closeBundle() {
      if (!id || id === 'sj') return
      const dist = resolve(__dirname, 'dist')
      const swap = (file: string, fn: (text: string) => string): void => {
        const path = resolve(dist, file)
        if (existsSync(path)) writeFileSync(path, fn(readFileSync(path, 'utf8')))
      }
      const rename = (t: string): string => t.split('SJ INVEST').join(name)
      swap('index.html', rename)
      swap('boot-watchdog.js', rename)
      swap('manifest.webmanifest', (t) => rename(t).replace(` 보험 업무 앱 (WEALTH · INSURANCE · FUTURE)`, ' 보험 업무 앱'))
      swap('host-redirect.js', () => '/* 회사별 배포 — 주소 이동 없음 */\n')
      const src = resolve(__dirname, 'brands', id)
      if (existsSync(src)) {
        // 이미지 등 공개 파일만 복사한다 (설정 파일 brand.env 는 올리지 않는다)
        cpSync(src, resolve(dist, 'brand'), { recursive: true, filter: (f) => !f.endsWith('.env') })
        const icon = resolve(src, 'icon-512.png')
        // 회사 아이콘으로 SJ 아이콘 3종(일반·192·마스크용)을 모두 덮어쓴다
        if (existsSync(icon)) {
          for (const f of ['sj-icon-512.png', 'sj-icon-192.png', 'sj-icon-maskable-512.png']) cpSync(icon, resolve(dist, f))
        }
      }
    }
  }
}

/**
 * 정적 고객 페이지(check.html, card.html)의 자리표에 사업자 정보·처리방침 링크·심의 표시를 넣는다.
 * 채울 정보가 아직 없거나 다른 회사용 빌드면 자리표만 지운다.
 */
function staticNoticesPlugin(): Plugin {
  const brandId = (process.env.VITE_BRAND_ID ?? '').trim()
  const isDefaultBrand = !brandId || brandId === 'sj'
  let outDir = resolve(__dirname, 'dist')
  return {
    name: 'sj-static-notices',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      for (const file of ['check.html', 'card.html']) {
        const path = resolve(outDir, file)
        if (!existsSync(path)) continue
        const html = readFileSync(path, 'utf8')
        writeFileSync(path, isDefaultBrand ? fillStaticNotices(html) : fillStaticNotices(html, null, null))
      }
    }
  }
}

/**
 * Standalone WEB build config for the SJ OS mobile PWA / staff web app.
 *
 * This is SEPARATE from electron.vite.config.ts — the Electron desktop build is
 * unchanged (`npm run dev` / `npm run build` still use electron-vite). This config
 * builds ONLY the renderer (src/renderer) into `dist/` for static hosting (Netlify).
 * No secrets here; Supabase URL/anon key come from Netlify env at build time
 * (import.meta.env). The renderer guards window.sj access so it runs without Electron.
 */
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: '/',
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared')
    }
  },
  // 웹 PWA 빌드 표식 — supabaseClient 가 배포 설정(env)과 무관하게 SJ Supabase 프로젝트로
  // 항상 접속하도록(환경변수 누락/오타로 인한 로그인 장애 방지). 공개 anon 키만 사용.
  // 기본 true(운영: 항상 SJ Supabase 접속). 로컬 데모 확인용으로만 SJ_WEB_FORCE_SUPABASE=0 로 끌 수 있음.
  define: {
    __SJ_WEB_BUILD__: JSON.stringify(process.env.SJ_WEB_FORCE_SUPABASE !== '0'),
    // 다른 회사용 빌드 표식 — SJ 서버 주소·키를 번들에서 뺀다 (supabaseClient.ts)
    __SJ_OTHER_BRAND_BUILD__: JSON.stringify(Boolean((process.env.VITE_BRAND_ID ?? '').trim()) && (process.env.VITE_BRAND_ID ?? '').trim() !== 'sj')
  },
  plugins: [react(), buildVersionPlugin(), brandAssetsPlugin(), staticNoticesPlugin()],
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: { index: resolve(__dirname, 'src/renderer/index.html') }
    }
  }
})
