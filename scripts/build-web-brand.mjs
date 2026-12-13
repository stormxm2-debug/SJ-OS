// 회사별 웹 빌드: brands/<id>/brand.env 를 읽어 그 설정으로 build:web 을 돌린다.
// 사용: npm run build:web:brand -- <id>
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const id = (process.argv[2] ?? '').trim()
if (!/^[a-z0-9-]+$/.test(id)) {
  console.error('사용법: npm run build:web:brand -- <id>   (예: jhflow)')
  process.exit(1)
}
const envFile = resolve(root, 'brands', id, 'brand.env')
if (!existsSync(envFile)) {
  console.error(`brands/${id}/brand.env 가 없습니다.`)
  process.exit(1)
}
const env = { ...process.env }
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = /^\s*(VITE_BRAND_[A-Z_]+)\s*=\s*(.*)$/.exec(line)
  // 이미 환경변수로 준 값(CI 시크릿·변수)이 있으면 그 값을 우선한다.
  if (m && !(env[m[1]] ?? '').trim()) env[m[1]] = m[2].trim()
}
if (env.VITE_BRAND_ID !== id) {
  console.error(`brand.env 의 VITE_BRAND_ID(${env.VITE_BRAND_ID}) 가 폴더 이름(${id})과 다릅니다.`)
  process.exit(1)
}
const r = spawnSync('npx', ['vite', 'build', '--config', 'vite.config.web.ts'], { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' })
process.exit(r.status ?? 1)
