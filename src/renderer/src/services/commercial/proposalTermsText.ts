/**
 * 약관 비교 2단계 — 제안서 글자에서 담보 설명 문구를 찾고, AI로 보내기 전에 개인정보를 가린다.
 * 외부 의존 없는 순수 함수만 둔다(테스트용).
 */

const squash = (s: string): string => s.replace(/\s+/g, '')

/** 담보 이름에서 괄호 꼬리표를 떼어 찾을 때 쓸 핵심 이름만 남긴다. */
export function coreName(coverageName: string): string {
  return squash(coverageName)
    .replace(/[[(（【<][^\])）】>]*[\])）】>]/g, '')
    .replace(/^(무배당|갱신형|비갱신형|기본계약|선택계약|특약|주계약)/, '')
    .replace(/(특약|특별약관|담보)$/, '')
}

const KEYWORDS = /지급|진단확정|보장|감액|면책|경과|최초|제외|해당|1회|입원|수술|한하여|이후|미만/g
const TABLE_ROW = /\d{1,3}(,\d{3})+\s*원?\s*$|\d+\s*(만원|천만원|억원)\s+\d{1,3}(,\d{3})+/

/**
 * 담보를 설명하는 문구를 찾는다. 담보표의 한 줄(금액·보험료만 있는 줄)은 건너뛰고,
 * '지급·진단확정·감액' 같은 말이 많이 들어 있는 곳을 고른다. 못 찾으면 null.
 */
export function findCoverageSnippet(lines: string[], coverageName: string, max = 450): string | null {
  const core = coreName(coverageName)
  if (core.length < 2) return null
  let best: { text: string; score: number } | null = null
  for (let i = 0; i < lines.length; i++) {
    if (!squash(lines[i]).includes(core)) continue
    const chunk = lines.slice(i, i + 6).join(' ')
    const score = (chunk.match(KEYWORDS) ?? []).length - (TABLE_ROW.test(lines[i]) ? 3 : 0)
    if (score >= 2 && (!best || score > best.score)) best = { text: chunk.slice(0, max), score }
  }
  return best?.text ?? null
}

/** 제안서 앞쪽에 적힌 고객 이름을 찾는다(피보험자·계약자·성명 옆 2~4글자). */
export function findPersonNames(lines: string[]): string[] {
  const names = new Set<string>()
  for (const line of lines.slice(0, 200)) {
    for (const m of line.matchAll(/(피보험자|계약자|성명|고객명|고객)\s*[:：]?\s*([가-힣]{2,4})(?=\s|님|$|\(|,)/g)) {
      if (!/보험|담보|정보|명의|본인|확인/.test(m[2])) names.add(m[2])
    }
  }
  return [...names]
}

/** 보내기 전에 개인정보를 가린다. */
export function maskPersonal(text: string, names: string[]): string {
  let out = text
    .replace(/\d{6}\s*-?\s*[1-4]\d{6}/g, '******-*******')
    .replace(/\d{6}\s*-\s*[1-4]\*+/g, '******-*******')
    .replace(/01[016789]\s*-?\s*\d{3,4}\s*-?\s*\d{4}/g, '***-****-****')
    .replace(/만\s?\d{1,2}\s?세(?!만기)/g, '만 ○○세')
  for (const n of names) if (n.length >= 2) out = out.split(n).join('○○○')
  return out
}
