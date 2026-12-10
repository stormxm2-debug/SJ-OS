/**
 * 보험금 청구서(공통 양식) — 빈칸만 채우면 A4 한 장으로 인쇄/PDF 저장.
 *
 * ★ 보험사 고유 양식이 아닌 '공통 양식'이다. 대부분 접수되지만, 보험사가 자사 양식·
 *   개인정보 동의서를 추가로 요구할 수 있다(화면에 고지). 서명란은 자필로 받는다.
 */

export const CLAIM_TYPES = ['입원', '통원', '수술', '진단', '실손의료비', '골절·화상', '사망·장해', '기타'] as const
export type ClaimType = (typeof CLAIM_TYPES)[number]

export interface ClaimFormInput {
  insurer: string
  fax?: string
  policyNo?: string
  insuredName: string
  insuredBirth?: string
  insuredPhone?: string
  claimantName?: string
  relation?: string
  accidentDate?: string
  hospital?: string
  diagnosis?: string
  claimTypes: ClaimType[]
  detail?: string
  bank?: string
  account?: string
  accountHolder?: string
  claimDate: string
  fcName?: string
  fcPhone?: string
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}
function fmtDate(iso?: string): string {
  if (!iso) return ''
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : iso
}
const v = (s?: string): string => (s && s.trim() ? esc(s.trim()) : '&nbsp;')

export function buildClaimFormHtml(input: ClaimFormInput): string {
  const types = CLAIM_TYPES.map((t) => `<span class="ck">${input.claimTypes.includes(t) ? '☑' : '☐'} ${t}</span>`).join('')
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"/>
<title>보험금 청구서 · ${esc(input.insuredName || '고객')}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Pretendard','Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif; color: #111827; font-size: 10.5pt; }
  .sheet { width: 100%; max-width: 182mm; margin: 0 auto; background: #fff; }
  @media screen { body { padding: 6mm; } }
  h1 { text-align: center; font-size: 20pt; letter-spacing: 0.3em; margin: 0 0 2mm; }
  .to { text-align: center; font-size: 11pt; margin-bottom: 5mm; }
  .to b { font-size: 13pt; }
  .fax { text-align: center; font-size: 9.5pt; color: #374151; margin: -3mm 0 5mm; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 4mm; }
  th, td { border: 1px solid #111827; padding: 2.2mm 2.5mm; vertical-align: middle; }
  th { width: 24mm; background: #f3f4f6; font-weight: 700; text-align: center; white-space: nowrap; }
  .sec { background: #111827; color: #fff; font-weight: 700; text-align: left; padding: 1.8mm 2.5mm; }
  .ck { display: inline-block; margin-right: 4mm; white-space: nowrap; }
  .tall { height: 26mm; vertical-align: top; white-space: pre-wrap; }
  .agree { font-size: 9pt; line-height: 1.55; color: #374151; margin-bottom: 5mm; }
  .sign { display: flex; justify-content: flex-end; align-items: flex-end; gap: 8mm; margin-top: 6mm; font-size: 11pt; }
  .sign .line { display: inline-block; min-width: 46mm; border-bottom: 1px solid #111827; text-align: center; padding-bottom: 1mm; }
  .foot { margin-top: 8mm; border-top: 1px dashed #9ca3af; padding-top: 2.5mm; font-size: 8.5pt; color: #6b7280; display: flex; justify-content: space-between; }
</style></head>
<body><div class="sheet">
  <h1>보험금 청구서</h1>
  <div class="to"><b>${v(input.insurer)}</b> 귀중</div>
  ${input.fax ? `<div class="fax">접수 팩스 ${esc(input.fax)}</div>` : ''}

  <table>
    <tr><td class="sec" colspan="4">1. 피보험자(환자)</td></tr>
    <tr><th>성명</th><td>${v(input.insuredName)}</td><th>생년월일</th><td>${v(fmtDate(input.insuredBirth))}</td></tr>
    <tr><th>연락처</th><td>${v(input.insuredPhone)}</td><th>증권번호</th><td>${v(input.policyNo)}</td></tr>
    <tr><th>청구인</th><td>${v(input.claimantName || input.insuredName)}</td><th>관계</th><td>${v(input.relation || '본인')}</td></tr>
  </table>

  <table>
    <tr><td class="sec" colspan="4">2. 청구 내용</td></tr>
    <tr><th>청구 유형</th><td colspan="3">${types}</td></tr>
    <tr><th>사고(발병)일</th><td>${v(fmtDate(input.accidentDate))}</td><th>병원명</th><td>${v(input.hospital)}</td></tr>
    <tr><th>진단명</th><td colspan="3">${v(input.diagnosis)}</td></tr>
    <tr><th>사고 경위<br/>·치료 내용</th><td colspan="3" class="tall">${v(input.detail)}</td></tr>
  </table>

  <table>
    <tr><td class="sec" colspan="6">3. 보험금 받을 계좌</td></tr>
    <tr><th>은행</th><td>${v(input.bank)}</td><th>계좌번호</th><td>${v(input.account)}</td><th>예금주</th><td>${v(input.accountHolder || input.insuredName)}</td></tr>
  </table>

  <div class="agree">
    위 내용은 사실과 다름이 없으며, 보험금 지급 심사를 위해 필요한 범위에서 개인(신용)정보 및 민감정보(진료기록 등)를
    보험회사가 수집·이용·조회하는 것에 동의합니다. 사실과 다르게 기재한 경우 보험금 지급이 제한될 수 있음을 확인합니다.
  </div>

  <div class="sign">
    <span>${v(fmtDate(input.claimDate))}</span>
    <span>청구인 <span class="line">${v(input.claimantName || input.insuredName)}</span> (서명 또는 인)</span>
  </div>

  <div class="foot">
    <span>※ 첨부: 진단서·진료비 영수증·세부내역서 등 청구 유형별 구비서류</span>
    <span>${input.fcName ? `담당 ${esc(input.fcName)}${input.fcPhone ? ` · ${esc(input.fcPhone)}` : ''}` : ''}</span>
  </div>
</div></body></html>`
}

/** 여러 보험사 청구서를 한 문서로 (보험사마다 새 쪽) — 한 번에 인쇄·PDF 저장용. */
export function buildClaimFormsHtml(inputs: ClaimFormInput[]): string {
  if (inputs.length === 0) return ''
  const docs = inputs.map(buildClaimFormHtml)
  if (docs.length === 1) return docs[0]
  const bodyOf = (doc: string): string => doc.slice(doc.indexOf('<body>') + 6, doc.lastIndexOf('</body>'))
  const head = docs[0].slice(0, docs[0].indexOf('<body>') + 6)
  const pages = docs.map((d, i) => (i === 0 ? bodyOf(d) : `<div style="break-before:page;page-break-before:always;padding-top:1px">${bodyOf(d)}</div>`))
  return `${head}${pages.join('')}</body></html>`
}
