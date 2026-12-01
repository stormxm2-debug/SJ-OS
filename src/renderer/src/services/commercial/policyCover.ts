/**
 * 증권 표지(보장 안내서) — 증권 전달 때 고객에게 함께 드리는 A4 한 장.
 *
 * 목적(대표 지시): 고객이 읽고 나서 ① 보험의 필요성·경각심을 느끼고 ② 담당 설계사를
 * 믿고 ③ 주변에 소개하고 싶어지게. 순수 함수로 HTML 문자열을 만든다 — 화면 미리보기
 * (iframe srcDoc)와 인쇄/PDF 저장이 같은 결과물을 쓰도록.
 *
 * 통계 문구는 출처·기준 연도를 함께 적는다(과장 광고 방지). 사은품·수익 보장 같은
 * 표현은 넣지 않는다.
 */

export interface PolicyCoverInput {
  customerName: string
  insurer?: string
  productName?: string
  contractDate?: string
  monthlyPremium?: string
  /** 주요 보장 — 한 줄에 하나 (예: "암 진단비 5,000만원") */
  coverages?: string
  /** 설계사 인사말 — 비우면 기본 문구 */
  message?: string
  fcName: string
  fcTitle?: string
  fcPhone?: string
  /** 소개 신청 QR (data URL) */
  referralQr?: string
  /** 발행일 (YYYY-MM-DD) */
  issuedOn: string
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

export function defaultCoverMessage(customerName: string): string {
  const who = customerName.trim() || '고객'
  return `${who}님, 소중한 결정에 깊이 감사드립니다.\n오늘 전해 드리는 증권은 ${who}님과 가족의 내일을 지키는 약속서입니다.\n가족이 아는 곳에 꼭 보관해 주시고, 무슨 일이 생기면 가장 먼저 저를 찾아 주세요.`
}

function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : iso
}

export function buildPolicyCoverHtml(input: PolicyCoverInput): string {
  const who = esc(input.customerName.trim() || '고객')
  const msg = esc((input.message?.trim() || defaultCoverMessage(input.customerName)).trim()).replace(/\n/g, '<br/>')
  const coverageLines = (input.coverages ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const infoRows: [string, string | undefined][] = [
    ['보험사', input.insurer],
    ['상품명', input.productName],
    ['계약일', input.contractDate ? fmtDate(input.contractDate) : undefined],
    ['월 보험료', input.monthlyPremium]
  ]
  const infoHtml = infoRows
    .filter(([, v]) => v && v.trim())
    .map(([k, v]) => `<div class="kv"><span>${k}</span><b>${esc(String(v))}</b></div>`)
    .join('')
  const coverageHtml = coverageLines.length
    ? `<ul class="cov">${coverageLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    : ''
  const fcName = esc(input.fcName || '담당 설계사')
  const fcTitle = esc(input.fcTitle?.trim() || '보험 전문 컨설턴트')
  const fcPhone = input.fcPhone ? esc(input.fcPhone) : ''

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"/>
<title>${who}님 보장 안내서</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #e9edf3; }
  body { font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif; color: #0e1e3a; }
  .page { width: 210mm; height: 297mm; margin: 0 auto; background: #fff; position: relative; overflow: hidden; display: flex; flex-direction: column; }
  .band { background: linear-gradient(120deg, #0e1e3a 0%, #1b3a6b 100%); color: #fff; padding: 11mm 14mm 8.5mm; position: relative; }
  .band:after { content: ''; position: absolute; left: 14mm; right: 14mm; bottom: 0; height: 1.2mm; background: linear-gradient(90deg, #c6982f, #e6c877, #c6982f); }
  .brand { display: flex; justify-content: space-between; align-items: baseline; font-size: 9pt; letter-spacing: 0.25em; color: #e6c877; font-weight: 700; }
  .brand small { letter-spacing: 0.15em; color: rgba(255,255,255,0.7); font-weight: 500; }
  h1 { margin: 5.5mm 0 2mm; font-size: 23pt; line-height: 1.25; font-weight: 800; letter-spacing: -0.02em; }
  h1 em { font-style: normal; color: #e6c877; }
  .sub { font-size: 10.5pt; color: rgba(255,255,255,0.88); line-height: 1.65; }
  .body { padding: 7mm 14mm 0; flex: 1; display: flex; flex-direction: column; gap: 5mm; }
  h2 { margin: 0 0 2.5mm; font-size: 12pt; font-weight: 800; display: flex; align-items: center; gap: 2mm; }
  h2:before { content: ''; width: 1.4mm; height: 4.2mm; background: #c6982f; border-radius: 1mm; }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
  .stat { border: 0.3mm solid #dfe5ee; border-radius: 3mm; padding: 3.5mm; background: #f7f9fc; }
  .stat b { display: block; font-size: 15pt; font-weight: 800; color: #b0821f; margin-bottom: 1mm; }
  .stat p { margin: 0; font-size: 8.8pt; line-height: 1.5; color: #334155; }
  .stat small { display: block; margin-top: 1.5mm; font-size: 7pt; color: #94a3b8; }
  .policy { border: 0.4mm solid #0e1e3a; border-radius: 3mm; padding: 4mm 4.5mm; display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 6mm; }
  .kv { display: flex; gap: 3mm; font-size: 10pt; border-bottom: 0.2mm dashed #dfe5ee; padding-bottom: 1.2mm; }
  .kv span { color: #64748b; width: 18mm; flex-shrink: 0; }
  .cov { grid-column: 1 / -1; margin: 1mm 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: 1.2mm 6mm; }
  .cov li { font-size: 9.8pt; padding-left: 4.5mm; position: relative; }
  .cov li:before { content: '✓'; position: absolute; left: 0; color: #059669; font-weight: 800; }
  .empty { grid-column: 1 / -1; font-size: 9pt; color: #94a3b8; }
  .call { display: grid; grid-template-columns: 1fr 1fr; gap: 1.6mm 6mm; margin: 0; padding: 0; list-style: none; }
  .call li { font-size: 9.6pt; line-height: 1.5; padding-left: 5mm; position: relative; }
  .call li:before { content: '☎'; position: absolute; left: 0; color: #c6982f; }
  .call li b { color: #0e1e3a; }
  .refer { margin-top: auto; background: #fdf7ea; border: 0.4mm solid #e6c877; border-radius: 4mm; padding: 5mm; display: flex; gap: 5mm; align-items: stretch; }
  .refer .txt { flex: 1; }
  .refer h3 { margin: 0 0 2mm; font-size: 13pt; font-weight: 800; color: #6b5216; }
  .refer p { margin: 0 0 3mm; font-size: 9.6pt; line-height: 1.65; color: #4a3b12; }
  .lines { display: grid; gap: 2.4mm; }
  .line { display: flex; gap: 3mm; font-size: 8.8pt; color: #8a6a1e; }
  .line span { flex: 1; border-bottom: 0.25mm solid #c6982f; }
  .qr { width: 33mm; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .qr img { width: 30mm; height: 30mm; border-radius: 2mm; background: #fff; padding: 1mm; border: 0.3mm solid #e6c877; }
  .qr small { margin-top: 1.5mm; font-size: 7.5pt; color: #6b5216; line-height: 1.35; }
  .fc { display: flex; align-items: center; justify-content: space-between; padding: 4.5mm 14mm 11mm; margin-top: 4mm; border-top: 0.3mm solid #dfe5ee; }
  .fc .who b { font-size: 13pt; }
  .fc .who span { font-size: 9pt; color: #64748b; margin-left: 2mm; }
  .fc .who div { font-size: 10.5pt; margin-top: 1mm; font-weight: 700; color: #1b3a6b; }
  .fc .sign { text-align: right; font-size: 9pt; color: #64748b; line-height: 1.6; }
  .fc .sign b { display: block; font-size: 11pt; color: #0e1e3a; }
  @media screen { body { padding: 6mm 0; } .page { box-shadow: 0 2mm 8mm rgba(14,30,58,0.18); } }
  @media print { html, body { background: #fff; } body { padding: 0; } }
</style></head>
<body><div class="page">
  <div class="band">
    <div class="brand">SJ INVEST <small>WEALTH · INSURANCE · FUTURE</small></div>
    <h1><em>${who}</em>님, 오늘부터<br/>든든하게 지켜드리겠습니다.</h1>
    <div class="sub">${msg}</div>
  </div>
  <div class="body">
    <section>
      <h2>알고 계셨나요?</h2>
      <div class="stats">
        <div class="stat"><b>10명 중 약 4명</b><p>기대수명까지 산다면 평생 한 번은 암을 겪게 됩니다.</p><small>국가암등록통계(2022년 기준) 약 38%</small></div>
        <div class="stat"><b>사망원인 1위, 암</b><p>심장질환·뇌혈관질환도 늘 상위권입니다. 누구에게나 일어날 수 있는 일입니다.</p><small>통계청 사망원인통계(2023년)</small></div>
        <div class="stat"><b>진짜 위험은 공백</b><p>치료비보다 무서운 건 일을 쉬는 동안의 생활비입니다. 보험은 그 공백을 메우는 준비입니다.</p><small>준비는 건강할 때만 할 수 있습니다</small></div>
      </div>
    </section>
    <section>
      <h2>${who}님의 보장 한눈에</h2>
      <div class="policy">${infoHtml}${coverageHtml}${!infoHtml && !coverageHtml ? '<div class="empty">상세 보장은 동봉된 증권을 확인해 주세요.</div>' : ''}</div>
    </section>
    <section>
      <h2>이럴 땐 꼭 저에게 먼저 연락 주세요</h2>
      <ul class="call">
        <li><b>병원 진료·입원·수술</b>을 받으셨을 때 — 받을 수 있는 보험금을 빠짐없이 챙겨 드립니다</li>
        <li><b>보험금 청구</b>는 사고일로부터 <b>3년</b>이 지나면 받을 수 없습니다 — 영수증은 버리지 마세요</li>
        <li><b>주소·연락처·계좌</b>가 바뀌었을 때 — 중요한 안내를 놓치지 않도록</li>
        <li><b>가족 보장</b>이나 <b>다른 보험</b>이 궁금할 때 — 중복·빈틈을 무료로 점검해 드립니다</li>
      </ul>
    </section>
    <section class="refer">
      <div class="txt">
        <h3>소중한 분께 저를 소개해 주세요</h3>
        <p>제가 가장 큰 보람을 느끼는 순간은 고객님께서 아끼는 분께 저를 소개해 주실 때입니다.<br/>
        가족·친구·동료 중 보험이 걱정되는 분이 계시면 연락처만 알려 주세요.<br/>
        ${who}님께 드린 것과 똑같은 정성으로, 부담 없이 꼼꼼하게 점검해 드리겠습니다.</p>
        <div class="lines">
          <div class="line">성함<span></span>연락처<span></span></div>
          <div class="line">성함<span></span>연락처<span></span></div>
        </div>
      </div>
      ${input.referralQr ? `<div class="qr"><img src="${input.referralQr}" alt="소개 신청 QR"/><small>휴대폰 카메라로 찍으면<br/>바로 소개 신청</small></div>` : ''}
    </section>
  </div>
  <div class="fc">
    <div class="who"><b>${fcName}</b><span>${fcTitle} · SJ INVEST</span>${fcPhone ? `<div>☎ ${fcPhone}</div>` : ''}</div>
    <div class="sign">${fmtDate(input.issuedOn)}<b>담당 설계사 ${fcName} 드림</b></div>
  </div>
</div></body></html>`
}
