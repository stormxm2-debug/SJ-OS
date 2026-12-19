/**
 * 증권 안내서(보장 제안서) — 증권 전달 때 고객에게 함께 드리는 A4 7페이지 책자.
 *
 * 컨셉(대표 지시, 재설계): '따뜻한 손편지' 톤. 크림색 종이 · 딥그린+골드 · 명조/손글씨체로
 * 설계사가 고객에게 직접 쓴 편지처럼 읽히게. 고객이 읽고 ① 보험의 필요성·경각심을 느끼고
 * ② 담당 설계사를 사람으로서 믿고 ③ 아끼는 사람을 '꼭' 소개하고 싶어지게 한다.
 *
 * 소개(referral) 비중을 크게: 전용 2페이지(왜 소개해야 하는가 / 소개란·약속)로 구성하고,
 * 중간 페이지 곳곳에도 '아끼는 분이 떠오른다면' 멘트를 자연스럽게 녹인다.
 *
 * 순수 함수로 HTML 문자열을 만든다 — 화면 미리보기(iframe srcDoc)와 인쇄/PDF가 동일 결과물.
 * 통계·금액은 '예시'로 표기한다(과장 광고 방지). 사은품·수익 보장 표현은 넣지 않는다.
 */

import { BRAND } from '@renderer/brand/brand'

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
  /**
   * 소개 대화 연습 — 지인이 하는 거절과 고객이 해 줄 말 (2026-12-08 대표 지시).
   * 비우면 기본 4개. 빈 배열([])이면 이 페이지를 빼고 만든다.
   */
  friendTalk?: FriendTalk[]
  /** 표지 위쪽 그림(앱 안의 그림 파일 주소). 없으면 그림 없이 그린다. */
  heroImageUrl?: string
  /** 소개 쪽 그림 — 마을 사람들이 하트 선으로 이어진 그림 */
  referImageUrl?: string
  /** 담당 설계사 약속 칸 그림 — 상담 장면 */
  promiseImageUrl?: string
}

export interface FriendTalk {
  /** 지인이 하는 거절 */
  objection: string
  /** 고객(나)이 지인에게 해 줄 말 */
  reply: string
}

/** 기본 소개 대화 — 고객 말투. {fc} 는 담당 설계사 이름으로 바뀐다. */
export const DEFAULT_FRIEND_TALK: FriendTalk[] = [
  { objection: '나 보험 이미 많이 들어 있어.', reply: '나도 그런 줄 알았는데, 점검받아 보니 겹치는 것도 있고 정작 필요한 건 빠져 있더라. 무료니까 확인만 한번 받아 봐.' },
  { objection: '괜히 보험료만 더 나가는 거 아니야?', reply: '나도 그게 걱정이었는데, 오히려 새는 보험료를 줄여 주더라고. 가입하라고 조르는 거 전혀 없어.' },
  { objection: '설계사 만나면 부담스러워서 싫어.', reply: '{fc} 님은 강요 안 하셔. 설명만 듣고, 결정은 네가 하면 돼. 나도 그래서 편하게 받았어.' },
  { objection: '나중에 시간 날 때 할게.', reply: '아프고 나면 늦대. 10분이면 되니까 이번에 그냥 받아 봐. 내가 연락처 전해 줄게.' }
]

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

export function defaultCoverMessage(customerName: string): string {
  const who = customerName.trim() || '고객'
  return `${who}님, 이 작은 책자는 보험 설명서가 아니라 제가 드리는 편지입니다.\n오늘 지키신 것이 얼마나 소중한지, 그리고 ${who}님이 아끼는 분들께도\n같은 든든함을 나눌 수 있는 방법을 담았습니다. 편하게 읽어 주세요.`
}

function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : iso
}

function won(n: number): string {
  return n.toLocaleString('ko-KR')
}

/** "월 198,000원" → 198000. 못 읽으면 null. */
function parseWon(s?: string): number | null {
  if (!s) return null
  const n = Number(s.replace(/[^0-9]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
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
  const fcName = esc(input.fcName || '담당 설계사')
  const fcTitle = esc(input.fcTitle?.trim() || '보험 전문 컨설턴트')
  const fcPhone = input.fcPhone ? esc(input.fcPhone) : ''
  const issued = fmtDate(input.issuedOn)

  const prem = parseWon(input.monthlyPremium)
  const total20Man = prem ? Math.round((prem * 12 * 20) / 10000) : null
  const dailyWon = prem ? Math.round((prem * 12) / 365) : null
  const reframeBig = total20Man ? `${won(total20Man)}만원` : '중형차 한 대 값'
  const reframeSub = prem
    ? `하루 약 ${won(dailyWon as number)}원 · 20년이면 약 ${won(total20Man as number)}만원`
    : '매일 조금씩이라 작아 보여도, 20년을 모으면'

  const seal = `<span class="seal" aria-hidden="true"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="47" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="50" cy="50" r="40" fill="none" stroke="currentColor" stroke-width="0.8"/><text x="50" y="44" text-anchor="middle" class="seal-sj">SJ</text><text x="50" y="62" text-anchor="middle" class="seal-sub">INVEST</text></svg></span>`

  // 소개 대화 페이지(talks) 유무로 총 페이지가 8/9로 달라진다 → footer 총계를 동적으로.
  const talks = (input.friendTalk ?? DEFAULT_FRIEND_TALK)
    .filter((t) => t.objection.trim() && t.reply.trim())
    .slice(0, 5)
  const totalPages = talks.length ? 9 : 8
  const pageFoot = (n: number): string =>
    `<footer class="pf"><span>${BRAND.name} · ${who}님께 드리는 편지</span><span>${n} <i>/</i> ${totalPages}</span></footer>`
  const pageHead = `<header class="ph"><span class="brand2">${BRAND.name}</span><span class="phr">든든한 내일을 위한 약속</span></header>`
  const weave = (t: string): string => `<div class="weave">✎ ${t}</div>`

  // ── 1. 표지 ──
  const covTop = coverageLines.slice(0, 6)
  const covMore = coverageLines.length - covTop.length
  const hero = input.heroImageUrl ? `<img class="hero-img" src="${esc(input.heroImageUrl)}" alt=""/>` : ''
  const page1 = `<div class="page cover">
    <div class="hero">${hero}
      <div class="hero-top"><span class="brand2">${BRAND.name}</span><span class="phr">${BRAND.tagline}</span></div>
      <div class="hero-title">
        <div class="eyebrow">${who}님만을 위한 보장 안내서 · ${issued}</div>
        <h1><em>${who}</em>님,<br/>믿고 맡겨 주셔서 고맙습니다</h1>
      </div>
    </div>
    <div class="cover-body">
      <p class="cover-msg">${msg}</p>
      <div class="glance">
        <div class="glance-h">${who}님의 보장, 한눈에</div>
        ${infoHtml ? `<div class="glance-info">${infoHtml}</div>` : ''}
        ${covTop.length ? `<ul class="glance-cov">${covTop.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${covMore > 0 ? `<div class="glance-more">외 ${covMore}개 보장 — 동봉된 증권에서 확인하세요</div>` : ''}` : ''}
        ${!infoHtml && !covTop.length ? '<div class="empty">상세 보장은 동봉된 증권을 확인해 주세요.</div>' : ''}
      </div>
      <div class="call">
        <div class="call-h">이럴 땐 바로 연락 주세요</div>
        <ul>
          <li><b>진단·입원·수술</b>을 받았을 때 — 청구는 제가 챙겨 드립니다</li>
          <li><b>병원 서류</b>(진단서·영수증)를 받았을 때 — 사진만 보내 주세요</li>
          <li><b>주소·연락처·계좌</b>가 바뀌었을 때</li>
          <li><b>아끼는 분</b>이 보험 때문에 고민할 때 — 점검은 무료입니다</li>
        </ul>
      </div>
    </div>
    <div class="cover-bot">
      <div class="cb-fc">${seal}<div><small>담당 설계사</small><b>${fcName}</b><span>${fcTitle}</span></div></div>
      ${fcPhone ? `<div class="cb-tel"><small>연락처</small><b>${fcPhone}</b></div>` : ''}
      <div class="cb-date"><small>드린 날</small><b>${issued}</b></div>
    </div>
  </div>`

  // ── 2. 대표 인사말 ──
  const pageCeo = `<div class="page">${pageHead}
    <div class="pc ceo">
      <div class="eyebrow2">대표 인사말 · A LETTER FROM CEO</div>
      <div class="ceo-quote">&ldquo;</div>
      <div class="ceo-body">
        <p>${who}님, 보험을 가입하셨다는 것은 앞으로 발생할 수 있는 경제적인 위험에 대비하기 위해 소중한 자산을 투자하셨다는 의미입니다.</p>
        <p>저는 ${who}님께서 매달 납입하시는 보험료를 결코 작은 돈이라고 생각하지 않습니다. 그 돈은 ${who}님께서 가족을 위해, 미래를 위해, 매일 열심히 일해서 만들어낸 소중한 돈입니다.</p>
        <p>그렇기 때문에 보험은 단순히 가입하는 것으로 끝나서는 안 됩니다. 왜 가지고 있는지, 언제 사용할 수 있는지, 실제로 문제가 발생했을 때 얼마나 도움을 받을 수 있는지 정확히 알고 계셔야 합니다.</p>
        <p>${who}님께서 보험을 사용해야 하는 순간, 제대로 활용하실 수 있도록 끝까지 함께하겠습니다.</p>
        <p class="ceo-highlight">보험의 시작은 가입이지만,<br/>보험의 가치는 필요한 순간에 증명됩니다.</p>
      </div>
      <div class="ceo-sign"><span>${BRAND.name} ${BRAND.ceoTitle}</span><b class="hand">${BRAND.ceoName}</b></div>
    </div>
    ${pageFoot(2)}
  </div>`

  // ── 3. 경각심(나이대별) ──
  const page2 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">첫 번째 이야기</div>
      <h2>오늘 건강한 것이,<br/>내일을 보장하진 않습니다</h2>
      <p class="alarm">평범한 어느 날입니다. 출근 준비를 하다 받은 전화 한 통, 혹은 건강검진 결과지의 한 줄 — <b>&ldquo;재검이 필요합니다.&rdquo;</b> 그 순간 가장 먼저 떠오르는 건 병이 아니라 <b>사람</b>입니다. <b>&lsquo;우리 애들은?&rsquo;, &lsquo;대출은?&rsquo;, &lsquo;내가 일을 못 하면?&rsquo;</b></p>
      <div class="stats">
        <div class="stat"><b>1위</b><span>우리나라 사망원인</span><small>통계청 · 2023 사망원인통계</small></div>
        <div class="stat"><b>3명 중 1명</b><span>평생 한 번은 암 경험<br/>(기대수명 기준)</span><small>보건복지부 · 국가암등록통계</small></div>
        <div class="stat"><b>하루 234명</b><span>암으로 세상을 떠납니다<br/>(연 85,271명)</span><small>통계청 · 2023 사망원인통계</small></div>
      </div>
      <div class="pullbox warn">
        <b>그래서, 꼭 알아 두실 한 가지</b>
        <p>보험은 <b>건강할 때만</b> 가입할 수 있습니다. 진단을 받은 뒤엔 아무리 돈이 많아도 들 수 없습니다. 준비할 수 있는 시간은 오직 <b>&lsquo;지금, 아프기 전&rsquo;</b>뿐입니다 — ${who}님은 그 시간을 놓치지 않으셨습니다.</p>
      </div>
      <p class="lead" style="margin:6mm 0 0">그렇다면 — 내 또래는 지금 어떤 수술을, <b>얼마에</b> 받고 있을까요? 바로 다음 장에서 숫자로 확인해 보세요.</p>
      ${weave(`이 글을 읽으며 떠오른 그 사람 — '아직 준비 안 됐을' 그분이, 바로 소개해 주셔야 할 분입니다.`)}
    </div>
    ${pageFoot(3)}
  </div>`

  // ── 4. 나이대별 많이 받는 수술 TOP3 + 비용 ──
  const pageAges = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">나이대별로 보면</div>
      <h2>내 나이대엔, 어떤 수술을<br/>얼마에 받고 있을까요?</h2>
      <p class="lead">나이가 들수록 수술은 '남의 일'이 아니라 '순서'입니다. 연령대별로 많이 받는 수술 세 가지와 들어가는 돈을 정리했습니다. <b>★</b>는 그 나이대에서 <b>가장 많이 받는 수술</b>입니다.</p>
      <div class="agegrid">
        <div class="agecard"><div class="ah">20대</div><ul>
          <li><span class="sn top">★ 제왕절개(출산)</span><span class="sc">약 200~300만원</span></li>
          <li><span class="sn">충수절제(맹장)</span><span class="sc">약 250~400만원</span></li>
          <li><span class="sn">치핵(치질)</span><span class="sc">약 120만원</span></li>
        </ul></div>
        <div class="agecard"><div class="ah">30대</div><ul>
          <li><span class="sn top">★ 제왕절개(출산)</span><span class="sc">약 200~300만원</span></li>
          <li><span class="sn">담낭 절제(담석)</span><span class="sc">약 300~500만원</span></li>
          <li><span class="sn">갑상선 절제</span><span class="sc">약 300만원</span></li>
        </ul></div>
        <div class="agecard"><div class="ah">40대</div><ul>
          <li><span class="sn top">★ 치핵(치질)</span><span class="sc">약 120만원</span></li>
          <li><span class="sn">담낭 절제(담석)</span><span class="sc">약 300~500만원</span></li>
          <li><span class="sn">디스크(추간판)</span><span class="sc">약 400~1,000만원</span></li>
        </ul></div>
        <div class="agecard"><div class="ah">50대</div><ul>
          <li><span class="sn top">★ 백내장</span><span class="sc">약 130~800만원</span></li>
          <li><span class="sn">척추(협착·디스크)</span><span class="sc">약 500~1,500만원</span></li>
          <li><span class="sn">위·대장암 수술</span><span class="sc">약 500~1,500만원</span></li>
        </ul></div>
        <div class="agecard"><div class="ah">60대</div><ul>
          <li><span class="sn top">★ 백내장</span><span class="sc">약 130~800만원</span></li>
          <li><span class="sn">무릎 인공관절</span><span class="sc">약 500~700만원</span></li>
          <li><span class="sn">심장 스텐트</span><span class="sc">약 700~1,200만원</span></li>
        </ul></div>
        <div class="agecard"><div class="ah">70대</div><ul>
          <li><span class="sn top">★ 백내장</span><span class="sc">약 130~800만원</span></li>
          <li><span class="sn">인공관절(무릎·고관절)</span><span class="sc">약 700~1,100만원</span></li>
          <li><span class="sn">고관절 골절 수술</span><span class="sc">약 700~1,000만원</span></li>
        </ul></div>
      </div>
      <span class="foot-note">※ 연령대별 가장 많은 수술(★)은 국민건강보험공단 '주요수술 통계연보' 기준(20·30대 제왕절개, 40대 치핵, 50대↑ 백내장). 금액은 건강보험심사평가원 등 공개자료 기반 예시(총진료비)이며, 백내장은 급여 단초점 약 130만·다초점렌즈 비급여 400~800만원. 산정특례·병원에 따라 달라집니다.</span>
      ${weave(`아끼는 그분은 지금 몇 살인가요? 그 나이의 '순서'가, 소개를 미루면 안 되는 이유입니다.`)}
    </div>
    ${pageFoot(4)}
  </div>`

  // ── 5. 치료비 '그 다음' (입원 비용) ──
  const page3 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">두 번째 이야기</div>
      <h2>진짜 무서운 건,<br/>치료비 '그 다음'입니다</h2>
      <p class="lead">앞 장에서 본 수술비도 만만치 않습니다. 그런데 큰 병은 '수술 한 번'으로 끝나지 않습니다. <b>건강보험이 안 되는 '그 옆의 비용'</b>이 입원 기간 내내, 가정을 더 흔듭니다.</p>
      <h3 class="mini">입원 '하루'에, 이만큼이 더 나갑니다</h3>
      <div class="bars">
        <div class="bar"><span class="bl">개인 간병비</span><div class="btrack"><div class="bfill" style="width:65%"></div></div><span class="bv">약 13만원</span></div>
        <div class="bar"><span class="bl">1인실 상급병실료</span><div class="btrack"><div class="bfill" style="width:100%"></div></div><span class="bv">약 20만원</span></div>
        <div class="bar"><span class="bl">비급여 치료·식대 등</span><div class="btrack"><div class="bfill" style="width:25%"></div></div><span class="bv">약 5만원</span></div>
        <div class="bar total"><span class="bl">하루 합계</span><div class="btrack"></div><span class="bv">약 38만원</span></div>
      </div>
      <div class="staystrip">그런데 입원은 생각보다 깁니다 — 실제 평균 입원일: <b>위암 수술 약 18일</b> · <b>무릎 인공관절 약 18일</b> · <b>췌장암 수술 약 31일</b> <small>(건강보험심사평가원)</small></div>
      <p class="costline">그러니 <b>3주(21일)</b>만 입원해도 하루 38만원 × 21일 = <b>약 800만원</b>, 한 달을 넘기면 <b>1,100만원</b>이 넘습니다 — 모두 치료비와는 <b>별도</b>입니다. 여기에 일을 못 쉬는 <b>'소득 공백'</b>까지 더해집니다.</p>
      <span class="foot-note">※ 간병비 10~17만원(건강보험공단 2023), 1인실 상급병실료 전국 평균 약 23만원·전액 비급여(병원별 편차 큼). 예시 금액입니다.</span>
      <h3 class="mini">게다가, 일하는 동안 '수입'은 멈춥니다</h3>
      <div class="tl">
        <div class="tl-row"><div class="tl-when">입원·수술</div><div class="tl-what">목돈 수백~수천만원이 <b>한 번에</b> 빠져나갑니다.</div></div>
        <div class="tl-row"><div class="tl-when">회복 2~3개월</div><div class="tl-what">일을 쉬는 동안 <b>수입은 0원</b>, 생활비는 매달 그대로.</div></div>
        <div class="tl-row"><div class="tl-when">복귀 후</div><div class="tl-what">체력·실적이 돌아오기까지 또 시간 — <b>저축이 가장 빨리 소진</b>됩니다.</div></div>
      </div>
      <h3 class="mini">보험이 있으면, 이 빈칸을 메웁니다</h3>
      <ul class="cope">
        <li><b>수술비·진단비</b>는 목돈으로, <b>입원일당·간병비 특약</b>은 비급여 하루하루를 채워 줍니다.</li>
        <li>저축을 깨지 않고 <b>치료에만 집중</b> — '어떻게 버티지'가 '이미 준비됐다'로 바뀝니다.</li>
      </ul>
    </div>
    ${pageFoot(5)}
  </div>`

  // ── 5. 보험료 리프레임 + 내 보장 요약 ──
  const page4 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">세 번째 이야기</div>
      <h2>매일 조금씩, 사실은<br/>'큰 결정'이었습니다</h2>
      <p class="lead">보험료는 하루로 나누면 커피 한 잔 값도 안 돼 작게 느껴집니다. 그런데 그 작은 돈을 20년 모으면, 결코 작지 않은 큰돈이 됩니다.</p>
      <div class="bignum">
        <div class="bn-cap">${who}님이 20년간 지켜 가는 약속</div>
        <div class="bn-main">${reframeBig}</div>
        <div class="bn-sub">${reframeSub}</div>
      </div>
      <div class="compare">
        <div class="cmp car">
          <div class="cmp-h">이 돈으로 '살 수 있는' 것</div>
          <b>신형 국산 중형차 한 대</b>
          <p>타는 순간부터 값이 떨어지고, 10년 뒤엔 폐차됩니다. 남는 게 없습니다.</p>
        </div>
        <div class="cmp ins">
          <div class="cmp-h">이 돈이 '지켜 주는' 것</div>
          <b>나와 가족의 '일상'</b>
          <p>아플 때 치료받을 자유, 쉬어도 무너지지 않는 생활. 돈으로 못 사는 것입니다.</p>
        </div>
      </div>
      <div class="promise-box">
        ${input.promiseImageUrl ? `<img class="promise-img" src="${esc(input.promiseImageUrl)}" alt=""/>` : ''}
        <div class="promise-t">
          <div class="promise-h">담당 설계사 ${fcName}의 약속</div>
          <ol>
            <li><b>청구는 제가 챙깁니다</b> — 병원 서류 사진만 보내 주세요.</li>
            <li><b>1년에 한 번, 제가 먼저 연락드립니다</b> — 빠진 보장·새는 보험료를 함께 봅니다.</li>
            <li><b>필요 없는 건 권하지 않습니다</b> — ${who}님 집 형편에 맞는 것만 말씀드립니다.</li>
          </ol>
        </div>
      </div>
      <p class="closing">${who}님은 이 큰돈을 차 한 대가 아니라 <b>'내일의 나와 가족'</b>을 지키는 데 쓰기로 결정하셨습니다. 차는 또 사면 되지만, 건강과 가정은 두 번 살 수 없습니다. 그래서 더 소중한 선택입니다.</p>
    </div>
    ${pageFoot(6)}
  </div>`

  // ── 6. 보험 감정 → 점검 ──
  const page5 = `<div class="page tint">${pageHead}
    <div class="pc">
      <div class="lead-num gold">네 번째 이야기</div>
      <h2>${who}님 주변에도,<br/>이런 분 꼭 계시죠?</h2>
      <p class="lead">아래를 읽다가 <b>떠오르는 얼굴</b>이 있다면, 그분이 바로 점검이 필요한 분입니다.</p>
      <div class="people">
        <div class="person"><b>보험료가 부담된다</b>는 친구<small>새는 보험료부터 찾아 드립니다</small></div>
        <div class="person"><b>무슨 보험을 들었는지 모르는</b> 부모님<small>흩어진 보험을 한 장으로 정리해 드립니다</small></div>
        <div class="person"><b>아기가 태어난·결혼한</b> 동생, 후배<small>가족이 늘 때가 점검 1순위입니다</small></div>
        <div class="person"><b>실비 하나만</b> 있는 동료<small>큰 병 진단비가 비어 있는 경우가 많습니다</small></div>
        <div class="person"><b>사회 초년생</b> 조카·자녀<small>첫 보험, 적은 돈으로 제대로 시작하게</small></div>
        <div class="person"><b>예전에 든 보험</b>을 그냥 두는 분<small>오래된 보험일수록 지금과 안 맞습니다</small></div>
      </div>
      <div class="statwide">
        <b>11조 2,000억 원</b>
        <div class="sw-t">
          <span>받을 수 있는데 주인을 못 찾은 <b>'숨은 보험금'</b> 규모입니다. 몰라서 못 받는 돈 — ${who}님 몫이 있을 수도 있습니다.</span>
          <small>금융감독원 '내보험찾아줌' · 2025.6</small>
        </div>
      </div>
      <h3 class="mini">그분께는 이렇게 해 드립니다 — 모두 무료</h3>
      <div class="steps">
        <div class="step"><em>1</em><p><b>무료 보장 점검</b> — 지금 든 보험에서 중복·누락·새는 보험료를 찾아냅니다.</p></div>
        <div class="step"><em>2</em><p><b>필요한 것만 비교</b> — 회사·상품 가리지 않고 가장 유리한 쪽으로 정리합니다.</p></div>
        <div class="step"><em>3</em><p><b>쉽게 설명</b> — 어려운 약관을 '우리 집 상황'에 맞춰 풀어 드립니다.</p></div>
        <div class="step"><em>4</em><p><b>평생 사후관리</b> — 청구·변경·숨은 보험금까지 끝까지 챙깁니다.</p></div>
      </div>
      <div class="pullbox soft center">
        <b>점검은 무료, 가입은 그분이 원할 때만.</b>
        <p>${who}님이 소개해 주신 분께는 무리하게 권하지 않습니다. ${who}님 얼굴에 누가 되지 않게 모시겠습니다.</p>
      </div>
    </div>
    ${pageFoot(7)}
  </div>`

  // ── 7. 소개 대화 — 지인이 거절하면 이렇게 (고객이 그대로 따라 말하게) ── (talks는 위에서 계산)
  const talkHtml = talks
    .map(
      (t) => `<div class="talk">
        <div class="talk-q"><span>지인</span>&ldquo;${esc(t.objection.trim())}&rdquo;</div>
        <div class="talk-a"><span>${who}님</span>&ldquo;${esc(t.reply.trim().replace(/\{fc\}/g, input.fcName.trim() || '담당 설계사'))}&rdquo;</div>
      </div>`
    )
    .join('')
  const pageTalk = talks.length
    ? `<div class="page tint">${pageHead}
    <div class="pc">
      <div class="lead-num gold">소개할 때, 이렇게 말해 주세요</div>
      <h2>아끼는 분이 이렇게 말하면,<br/>이렇게 답해 주세요</h2>
      <p class="lead">처음엔 누구나 망설입니다. ${who}님도 그러셨을 거예요. 아래 대화를 한 번 소리 내어 읽어 보시면, 소개가 훨씬 자연스러워집니다.</p>
      <div class="talks">${talkHtml}</div>
      <div class="pullbox soft center">
        <b>가입이 아니라 '점검'을 선물하는 겁니다.</b>
        <p>점검은 무료이고, 결정은 그분이 하십니다. 그래서 부담 없이 권하셔도 됩니다.</p>
      </div>
    </div>
    ${pageFoot(8)}
  </div>`
    : ''

  // ── 8. 소개 — 왜 소개 + 소개란 + 서명 ──
  const page6 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num gold">마지막, 가장 하고 싶은 이야기</div>
      <h2>아끼는 분일수록,<br/>꼭 소개해 주세요</h2>
      <p class="story">친한 분이 <b>“500만원만 빌려줄 수 있어?”</b> 하면, 드릴 수는 있어도 마음이 불편합니다. 하지만 <b>소개는 다릅니다.</b> 내 돈 한 푼 들이지 않고, 그분이 ${who}님처럼 <b>제대로 점검받을 기회</b>를 선물하는 것이니까요.</p>
      ${input.referImageUrl ? `<img class="refer-img" src="${esc(input.referImageUrl)}" alt=""/>` : ''}
      <h3 class="mini">소개는 이렇게 쉬워요</h3>
      <div class="easy">
        <div class="easy-s"><em>1</em><b>이름과 연락처만</b><span>아래 칸에 적어 사진을 보내 주시거나, QR을 찍어 주세요</span></div>
        <div class="easy-s"><em>2</em><b>제가 먼저, 정중하게</b><span>&lsquo;${who}님 소개로 연락드렸습니다&rsquo; 하고 인사드립니다</span></div>
        <div class="easy-s"><em>3</em><b>무료 점검만 해 드려요</b><span>가입 권유 없이, 그분 보험을 쉽게 정리해 드립니다</span></div>
      </div>
      <h3 class="mini">${who}님이 아끼는 그 한 분을 적어 주세요</h3>
      <div class="refer">
        <div class="lines">
          <div class="line"><em>1</em>성함<span></span>연락처<span></span></div>
          <div class="line"><em>2</em>성함<span></span>연락처<span></span></div>
          <div class="line"><em>3</em>성함<span></span>연락처<span></span></div>
          <div class="line"><em>4</em>성함<span></span>연락처<span></span></div>
        </div>
        ${input.referralQr ? `<div class="qr"><img src="${input.referralQr}" alt="소개 신청 QR"/><small>휴대폰 카메라로 찍으면<br/>바로 소개 신청</small></div>` : ''}
      </div>
      <div class="fc">
        <div class="who">${seal}<div class="who-t"><b>${fcName}</b><span>${fcTitle} · ${BRAND.name}</span>${fcPhone ? `<div class="tel">☎ ${fcPhone}</div>` : ''}</div></div>
        <div class="sign"><span>${issued}</span><b class="hand">${fcName} 드림</b></div>
      </div>
    </div>
    ${pageFoot(talks.length ? 9 : 8)}
  </div>`

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"/>
<title>${who}님께 드리는 편지 · 보장 안내서</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;800;900&family=Gowun+Dodum&family=Nanum+Pen+Script&display=swap');
  :root{
    --serif:'Gowun Dodum','Noto Sans KR','Apple SD Gothic Neo',sans-serif;
    --hand:'Nanum Pen Script','Gowun Batang',cursive;
    --sans:'Pretendard','Noto Sans KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif;
    /* 친근한 안내서 색 — 크림 바탕 · 진한 남색 글씨 · 코랄(살구) 강조 · 하늘·민트 보조 */
    --paper:#fffaf3; --card:#ffffff; --ink:#3d4456; --ink2:#22304a;
    --green:#22304a; --green2:#e2725b; --green-soft:#fdece6; --green-line:#f7cfc3;
    --gold:#e2725b; --gold2:#f4a58f; --gold-soft:#fdece6;
    --brick:#d4553f; --muted:#7b8294; --line:#efe5d8;
  }
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #ece4d8; }
  body { font-family: var(--sans); color: var(--ink); line-height: 1.6; letter-spacing: -0.005em; }
  .page { width: 210mm; height: 297mm; margin: 0 auto; background: var(--paper); position: relative; overflow: hidden; display: flex; flex-direction: column; page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .page.tint { background: #fdf3ea; }

  .ph { display: flex; justify-content: space-between; align-items: baseline; padding: 11mm 17mm 4mm; }
  .brand2 { font-family: var(--sans); font-size: 10.5pt; letter-spacing: 0.24em; color: var(--green); font-weight: 800; }
  .phr { font-size: 9.5pt; letter-spacing: 0.04em; color: var(--muted); }
  .pf { margin-top: auto; display: flex; justify-content: space-between; align-items: center; padding: 4mm 17mm 11mm; font-size: 8pt; color: var(--muted); font-family: var(--sans); }
  .pf i { color: var(--gold); font-style: normal; margin: 0 0.4mm; }
  .pc { padding: 7mm 17mm 0; flex: 1; display: flex; flex-direction: column; }

  .lead-num { font-family: var(--sans); font-size: 9pt; font-weight: 700; letter-spacing: 0.22em; color: var(--gold); line-height: 1; margin-bottom: 3mm; }
  .lead-num.gold { color: var(--gold); }
  h2 { margin: 0 0 1mm; font-family: var(--serif); font-size: 24pt; line-height: 1.38; font-weight: 400; color: var(--ink2); letter-spacing: -0.01em; }
  h3.mini { margin: 7mm 0 3mm; font-size: 13pt; font-weight: 700; color: var(--green); display: flex; align-items: center; gap: 2.5mm; }
  h3.mini:before { content: ''; width: 5mm; height: 0.6mm; background: var(--gold); }
  .lead { margin: 4mm 0 5mm; font-size: 11.5pt; line-height: 1.85; color: #334155; }
  .lead b, .story b, .closing b, .cope b, .refer-p b, .promise b, .pullbox b, .sc-note b { color: var(--green); font-weight: 700; }
  .weave { margin-top: auto; font-family: var(--hand); font-size: 15pt; color: var(--gold); line-height: 1.45; padding: 3mm 4.5mm; background: var(--gold-soft); border-radius: 3mm; margin-bottom: 2mm; }

  /* 표지 — 크림 바탕 · 가족 그림 · 둥근 제목체 · 둥근 카드 (친근하게, 2026-12-19) */
  .cover { background: #fffaf3; color: #22304a; }
  /* 제목이 그림 속 사람을 가리지 않게 — 제목 먼저, 그림은 그 아래 둥근 칸으로 */
  .hero { display: flex; flex-direction: column; }
  .hero-img { order: 3; display: block; width: calc(100% - 34mm); margin: 4mm 17mm 3mm; height: 64mm; object-fit: cover; object-position: center 62%; border-radius: 5mm; }
  .hero-top, .hero-title { position: relative; z-index: 1; }
  .hero-top { display: flex; justify-content: space-between; align-items: baseline; padding: 11mm 17mm 0; }
  .hero-top .brand2 { color: #22304a; }
  .hero-top .phr { color: #7b8294; font-family: var(--sans); font-size: 7.5pt; letter-spacing: 0.2em; }
  .hero-title { padding: 6mm 17mm 0; }
  .eyebrow { display: inline-block; font-size: 9.5pt; font-weight: 700; color: #ffffff; background: #e2725b; border-radius: 20mm; padding: 1.2mm 4mm; margin-bottom: 3.5mm; }
  .cover h1 { margin: 0; font-family: var(--serif); font-size: 27pt; line-height: 1.3; font-weight: 400; color: #22304a; }
  .cover h1 em { font-style: normal; color: #e2725b; }
  .cover-body { padding: 0 17mm; display: flex; flex-direction: column; gap: 3.2mm; }
  .cover-msg { margin: 0; font-size: 10.3pt; line-height: 1.85; color: #3d4456; }
  .glance { background: #ffffff; border: 0.3mm solid #efe5d8; border-radius: 4mm; padding: 4.5mm 5.5mm; box-shadow: 0 1mm 3mm rgba(34,48,74,0.06); }
  .glance-h { font-family: var(--serif); font-size: 13.5pt; color: #22304a; margin-bottom: 3mm; }
  .glance-info { display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 6mm; padding-bottom: 3mm; border-bottom: 0.25mm dashed #f1d9cd; }
  .glance-info .kv { display: flex; justify-content: space-between; gap: 3mm; font-size: 9.8pt; }
  .glance-info .kv span { color: #7b8294; white-space: nowrap; }
  .glance-info .kv b { color: #22304a; font-weight: 700; text-align: right; }
  .glance-cov { list-style: none; margin: 3mm 0 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 1.6mm 6mm; }
  .glance-cov li { position: relative; padding-left: 5.5mm; font-size: 9.8pt; line-height: 1.5; color: #22304a; font-weight: 500; }
  .glance-cov li:before { content: '✓'; position: absolute; left: 0; top: -0.2mm; width: 4mm; height: 4mm; border-radius: 50%; background: #fdece6; color: #e2725b; font-weight: 900; font-size: 7.5pt; display: flex; align-items: center; justify-content: center; }
  .glance-more { margin-top: 2mm; font-size: 8.3pt; color: #7b8294; }
  .glance .empty { font-size: 9.8pt; color: #7b8294; }
  .call { background: #e8f3fb; border-radius: 4mm; padding: 4mm 5.5mm; }
  .call-h { font-family: var(--serif); font-size: 12.5pt; margin-bottom: 2mm; color: #22304a; }
  .call ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 1.5mm; }
  .call li { font-size: 9.6pt; line-height: 1.5; color: #3d4456; padding-left: 5mm; position: relative; }
  .call li:before { content: '☎'; position: absolute; left: 0; top: 0; font-size: 8pt; color: #4a90c8; }
  .call li b { color: #22304a; font-weight: 700; }
  .cover-bot { margin-top: auto; display: flex; align-items: center; gap: 10mm; padding: 5mm 17mm 11mm; border-top: 0.3mm dashed #efd8cc; }
  .cover-bot small { display: block; font-size: 7.5pt; color: #7b8294; margin-bottom: 0.8mm; }
  .cover-bot b { font-size: 11pt; color: #22304a; font-weight: 800; }
  .cb-fc { display: flex; align-items: center; gap: 3.5mm; flex: 1; }
  .cb-fc b { font-family: var(--serif); font-weight: 400; font-size: 14pt; }
  .cb-fc span { display: block; font-size: 8.3pt; color: #7b8294; }
  .cb-fc .seal { width: 13mm; height: 13mm; color: #e2725b; }
  .cb-tel b { color: #e2725b; font-size: 12.5pt; }

  /* 담당 설계사의 약속 (6쪽) */
  .promise-box { display: flex; gap: 5mm; align-items: center; background: #ffffff; border: 0.3mm solid #efe5d8; border-radius: 4mm; padding: 4mm; margin: 5mm 0 4mm; }
  .promise-img { width: 52mm; height: 39mm; object-fit: cover; border-radius: 3mm; flex-shrink: 0; }
  .promise-h { font-family: var(--serif); font-size: 13pt; color: #22304a; margin-bottom: 2mm; }
  .promise-t ol { margin: 0; padding-left: 4.5mm; }
  .promise-t li { font-size: 9.8pt; line-height: 1.6; color: #3d4456; margin-bottom: 1mm; }
  .promise-t li b { color: #e2725b; }

  /* 주변에 이런 분 (7쪽) */
  .people { display: grid; grid-template-columns: 1fr 1fr; gap: 2.6mm; margin: 2mm 0 5mm; }
  .person { background: #ffffff; border: 0.3mm solid #f1d9cd; border-radius: 3.5mm; padding: 3mm 4mm; font-size: 10.5pt; line-height: 1.45; color: #22304a; }
  .person b { color: #e2725b; }
  .person small { display: block; margin-top: 0.8mm; font-size: 8.6pt; color: #7b8294; }

  /* 소개는 이렇게 쉬워요 (9쪽) */
  .refer-img { width: 100%; height: 58mm; object-fit: cover; border-radius: 4mm; margin: 3mm 0 0; }
  .easy { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 3mm; margin-bottom: 1mm; }
  .easy-s { background: #ffffff; border: 0.3mm solid #f1d9cd; border-radius: 3.5mm; padding: 3.2mm 3.5mm; }
  .easy-s em { font-style: normal; display: inline-flex; width: 6mm; height: 6mm; border-radius: 50%; background: #e2725b; color: #fff; font-weight: 800; font-size: 9pt; align-items: center; justify-content: center; margin-bottom: 1.5mm; }
  .easy-s b { display: block; font-size: 10.5pt; color: #22304a; margin-bottom: 0.8mm; }
  .easy-s span { display: block; font-size: 8.8pt; line-height: 1.5; color: #7b8294; }

  /* 인장 seal */
  .seal { display: inline-block; width: 15mm; height: 15mm; color: var(--gold); flex-shrink: 0; }
  .seal svg { width: 100%; height: 100%; }
  .seal-sj { font-family: var(--sans); font-weight: 800; font-size: 26px; fill: currentColor; letter-spacing: 1px; }
  .seal-sub { font-family: var(--sans); font-weight: 700; font-size: 11px; fill: currentColor; letter-spacing: 3px; }

  /* 대표 인사말 */
  .pc.ceo { justify-content: center; padding-top: 0; padding-bottom: 4mm; }
  .eyebrow2 { font-family: var(--sans); font-size: 9.5pt; letter-spacing: 0.22em; color: var(--gold); font-weight: 700; margin-bottom: 1mm; }
  .ceo-quote { font-family: Georgia, serif; font-size: 48pt; line-height: 0.4; color: var(--gold2); margin: 4mm 0 2mm; }
  .ceo-body p { margin: 0 0 5mm; font-size: 12.5pt; line-height: 2.0; color: #334155; }
  .ceo-highlight { font-size: 15pt; font-weight: 700; color: var(--green); line-height: 1.7; border-left: 1.2mm solid var(--gold); padding-left: 5mm; margin-top: 7mm; }
  .ceo-sign { margin-top: 8mm; text-align: right; }
  .ceo-sign span { display: block; font-family: var(--sans); font-size: 9pt; letter-spacing: 0.1em; color: var(--muted); margin-bottom: 0mm; }
  .ceo-sign b.hand { font-family: var(--hand); font-size: 30pt; color: var(--ink2); font-weight: 400; }

  /* 나이대 표 */
  .ages { width: 100%; border-collapse: separate; border-spacing: 0; border: 0.3mm solid var(--line); border-radius: 2mm; overflow: hidden; }
  .ages th, .ages td { padding: 3mm 3mm; text-align: left; vertical-align: top; font-size: 10pt; line-height: 1.5; border-bottom: 0.25mm solid var(--line); }
  .ages thead th { background: var(--green); color: #ffffff; font-weight: 700; font-size: 9pt; font-family: var(--sans); }
  .ages tbody tr:nth-child(even) td { background: rgba(226,114,91,0.05); }
  .ages tbody tr:last-child td { border-bottom: none; }
  .ages .age { color: var(--green); font-weight: 700; white-space: nowrap; }
  .ages td.cost { color: var(--brick); font-weight: 700; white-space: nowrap; font-family: var(--sans); font-size: 9.5pt; }
  .foot-note { display: block; margin-top: 2.5mm; font-size: 8pt; color: var(--muted); line-height: 1.5; font-family: var(--sans); }

  .pullbox { margin-top: 6mm; background: var(--card); border: 0.3mm solid var(--line); border-left: 1.2mm solid var(--gold); border-radius: 0 3mm 3mm 0; padding: 5mm 6mm; }
  .pullbox.soft { background: var(--green-soft); border: 0.3mm solid var(--green-line); border-left: 1.2mm solid var(--green2); }
  .pullbox.center { text-align: center; }
  .pullbox > b { display: block; font-size: 13.5pt; font-weight: 700; color: var(--green); margin-bottom: 2.5mm; }
  .pullbox p { margin: 0; font-size: 10.5pt; line-height: 1.8; color: #334155; }

  /* 예시 사례 카드 */
  .case { margin-top: 5mm; background: var(--card); border: 0.3mm solid var(--line); border-left: 1.2mm solid var(--green2); border-radius: 0 3mm 3mm 0; padding: 4.5mm 5.5mm; }
  .case-h { font-family: var(--sans); font-size: 9pt; font-weight: 800; color: var(--green); letter-spacing: 0.02em; margin-bottom: 2mm; }
  .case-b { margin: 0; font-size: 10.5pt; line-height: 1.8; color: #334155; }
  .case-b b { color: var(--brick); font-weight: 700; }

  /* 단계 (소개하면 이렇게 해드립니다) */
  .steps { display: grid; gap: 3mm; margin: 1mm 0 0; }
  .step { display: flex; gap: 3.5mm; align-items: flex-start; }
  .step em { font-style: normal; flex-shrink: 0; width: 6.5mm; height: 6.5mm; border-radius: 50%; background: var(--green); color: #ffffff; font-family: var(--sans); font-size: 9.5pt; font-weight: 800; display: flex; align-items: center; justify-content: center; margin-top: 0.3mm; }
  .step p { margin: 0; font-size: 10.5pt; line-height: 1.65; color: #334155; }
  .step p b { color: var(--green); font-weight: 700; }

  /* 타임라인 (한 달 한 달) */
  .tl { display: grid; gap: 0; margin: 1mm 0 0; }
  .tl-row { display: flex; gap: 4mm; align-items: baseline; padding: 2.6mm 0; border-bottom: 0.2mm dashed var(--line); }
  .tl-row:last-child { border-bottom: none; }
  .tl-when { font-family: var(--sans); font-size: 9pt; font-weight: 800; color: var(--green); width: 24mm; flex-shrink: 0; }
  .tl-what { font-size: 10pt; line-height: 1.55; color: #334155; }
  .tl-what b { color: var(--brick); font-weight: 700; }

  /* 실제 수술비 테이블 */
  .surg { width: 100%; border-collapse: separate; border-spacing: 0; border: 0.3mm solid var(--line); border-radius: 2mm; overflow: hidden; margin-top: 1mm; }
  .surg th, .surg td { padding: 2.7mm 4mm; text-align: left; font-size: 10pt; border-bottom: 0.25mm solid var(--line); vertical-align: baseline; }
  .surg thead th { background: var(--green); color: #ffffff; font-family: var(--sans); font-weight: 700; font-size: 8.8pt; }
  .surg tbody tr:nth-child(even) td { background: rgba(226,114,91,0.05); }
  .surg tbody tr:last-child td { border-bottom: none; }
  .surg .nm { font-weight: 700; color: var(--ink2); }
  .surg .amt { color: var(--brick); font-weight: 700; font-family: var(--sans); font-size: 9.8pt; white-space: nowrap; text-align: right; }
  .surg .stay { color: var(--muted); font-family: var(--sans); font-size: 9pt; white-space: nowrap; text-align: right; }

  /* 입원 하루 비용 — 막대 시각화 */
  .bars { display: grid; gap: 2.8mm; margin: 1mm 0 3mm; }
  .bar { display: grid; grid-template-columns: 33mm 1fr 17mm; align-items: center; gap: 3mm; }
  .bar .bl { font-family: var(--sans); font-size: 9pt; color: #334155; }
  .bar .btrack { background: #f6e8dc; border-radius: 1mm; height: 6.5mm; overflow: hidden; }
  .bar .bfill { height: 100%; background: linear-gradient(90deg, #d4553f, #f0a08c); border-radius: 1mm; }
  .bar .bv { font-family: var(--sans); font-weight: 800; color: var(--brick); font-size: 10pt; text-align: right; white-space: nowrap; }
  .bar.total { border-top: 0.3mm solid var(--line); padding-top: 2.5mm; margin-top: 0.5mm; }
  .bar.total .bl { font-weight: 800; color: var(--ink2); font-size: 10pt; }
  .bar.total .btrack { background: transparent; }
  .bar.total .bv { font-size: 14pt; }
  .costline { margin: 0 0 1mm; font-size: 11pt; line-height: 1.75; color: #334155; }
  .costline b { color: var(--brick); font-weight: 700; }
  .staystrip { font-family: var(--sans); font-size: 9.3pt; line-height: 1.5; color: #334155; background: var(--green-soft); border: 0.3mm solid var(--green-line); border-radius: 2mm; padding: 2.8mm 4mm; margin: 0 0 3mm; }
  .staystrip b { color: var(--green); font-weight: 700; }
  .staystrip small { color: var(--muted); font-family: var(--sans); font-size: 7.8pt; }

  /* 나이대별 수술 TOP3 카드 그리드 */
  .agegrid { display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; margin: 1mm 0 2mm; }
  .agecard { border: 0.3mm solid var(--line); border-radius: 2.5mm; background: var(--card); overflow: hidden; }
  .agecard .ah { background: var(--green); color: #ffffff; font-family: var(--sans); font-weight: 800; font-size: 11pt; padding: 2.2mm 4mm; letter-spacing: 0.02em; }
  .agecard ul { margin: 0; padding: 2.6mm 4mm 3mm; list-style: none; display: grid; gap: 2mm; }
  .agecard li { display: flex; justify-content: space-between; align-items: baseline; gap: 2.5mm; }
  .agecard .sn { font-size: 9.3pt; color: var(--ink2); line-height: 1.25; }
  .agecard .sn.top { font-weight: 700; color: var(--green); }
  .agecard .sc { font-family: var(--sans); font-weight: 700; color: var(--brick); font-size: 8.8pt; white-space: nowrap; text-align: right; flex-shrink: 0; }

  /* 경각심 — 충격 통계 스트립 */
  .alarm { font-size: 12.5pt; line-height: 1.95; color: var(--ink2); margin: 4mm 0 5mm; }
  .alarm b { color: var(--brick); font-weight: 700; }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; margin: 0 0 5mm; }
  .stat { background: var(--card); border: 0.3mm solid var(--line); border-top: 1mm solid var(--brick); border-radius: 0 0 2mm 2mm; padding: 4mm 3mm 3.5mm; text-align: center; }
  .stat b { display: block; font-family: var(--sans); font-size: 20pt; font-weight: 800; color: var(--brick); line-height: 1.05; }
  .stat span { display: block; font-size: 9pt; color: #334155; margin-top: 2mm; line-height: 1.45; }
  .stat small { display: block; font-family: var(--sans); font-size: 6.8pt; color: var(--muted); margin-top: 1.5mm; }
  .pullbox.warn { background: #fff1f2; border: 0.3mm solid #fecdd3; border-left: 1.2mm solid var(--brick); }
  .pullbox.warn > b { color: var(--brick); }
  .talks { margin-top: 5mm; display: flex; flex-direction: column; gap: 4mm; }
  .talk { background: var(--card); border: 0.3mm solid var(--line); border-radius: 3mm; padding: 4mm 5mm; }
  .talk-q, .talk-a { font-size: 10.5pt; line-height: 1.7; }
  .talk-q { color: var(--muted); }
  .talk-a { margin-top: 2mm; color: var(--ink2); font-weight: 700; }
  .talk-q span, .talk-a span { display: inline-block; min-width: 16mm; margin-right: 2mm; padding: 0.4mm 2mm; border-radius: 2mm; font-family: var(--sans); font-size: 8pt; font-weight: 700; text-align: center; }
  .talk-q span { background: #e2e8f0; color: var(--muted); }
  .talk-a span { background: var(--green); color: #fff; }

  /* 보험 감정 (흔한 속마음 인용) */
  .feelings { display: grid; gap: 2.6mm; margin: 4mm 0 5mm; }
  .feel { background: var(--card); border: 0.3mm solid var(--line); border-left: 1mm solid var(--gold2); border-radius: 0 2mm 2mm 0; padding: 3mm 4.5mm; font-size: 11pt; color: var(--ink2); }
  /* 숨은 보험금 와이드 스탯 */
  .statwide { background: linear-gradient(135deg, #2f4a74 0%, #22304a 100%); color: #ffffff; border-radius: 3mm; padding: 5mm 6mm; margin-bottom: 1mm; display: flex; align-items: baseline; gap: 5mm; flex-wrap: wrap; }
  .statwide b { font-family: var(--sans); font-size: 25pt; font-weight: 800; color: #ffffff; line-height: 1; flex-shrink: 0; }
  .statwide .sw-t { flex: 1; min-width: 70mm; }
  .statwide .sw-t span { display: block; font-size: 10.5pt; line-height: 1.6; color: rgba(255,255,255,0.92); }
  .statwide .sw-t span b { font-size: 10.5pt; color: #ffffff; }
  .statwide .sw-t small { display: block; font-family: var(--sans); font-size: 7.5pt; color: var(--gold2); margin-top: 1.5mm; letter-spacing: 0.02em; }

  /* 시나리오 */
  .scenario { border: 0.3mm solid var(--line); border-radius: 3mm; overflow: hidden; background: var(--card); }
  .sc-title { background: var(--green); color: #ffffff; padding: 3.5mm 5mm; font-size: 11.5pt; font-weight: 700; }
  .sc-rows { padding: 2mm 5mm; }
  .sc-row { display: flex; justify-content: space-between; align-items: center; padding: 2.8mm 0; border-bottom: 0.2mm dashed var(--line); font-size: 10.5pt; }
  .sc-row span { color: #334155; }
  .sc-row b { color: var(--ink2); font-weight: 700; font-family: var(--sans); font-size: 10pt; }
  .sc-row.minus b { color: var(--brick); }
  .sc-sum { display: flex; justify-content: space-between; align-items: center; padding: 3.5mm 5mm; margin: 1mm -5mm 0; background: #fff1f2; }
  .sc-sum span { font-weight: 700; color: var(--ink2); font-size: 10.5pt; }
  .sc-sum b { font-size: 15pt; font-weight: 700; color: var(--brick); font-family: var(--sans); }
  .sc-note { padding: 0 5mm 4mm; font-size: 8.5pt; color: var(--muted); font-family: var(--sans); }
  .cope { margin: 0; padding: 0; list-style: none; display: grid; gap: 3mm; }
  .cope li { font-size: 10.5pt; line-height: 1.6; padding-left: 6mm; position: relative; color: #334155; }
  .cope li:before { content: '✓'; position: absolute; left: 0; color: var(--green2); font-weight: 800; }

  /* 리프레임 */
  .bignum { background: linear-gradient(135deg, #2f4a74 0%, #22304a 100%); color: #ffffff; border-radius: 4mm; padding: 9mm 6mm; text-align: center; margin-bottom: 5mm; }
  .bn-cap { font-size: 10pt; color: var(--gold2); margin-bottom: 2mm; }
  .bn-main { font-family: var(--sans); font-size: 38pt; font-weight: 800; color: #ffffff; line-height: 1.05; letter-spacing: -0.02em; }
  .bn-sub { margin-top: 2.5mm; font-size: 10.5pt; color: rgba(255,255,255,0.85); font-family: var(--sans); }
  .compare { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
  .cmp { border: 0.3mm solid var(--line); border-radius: 3mm; padding: 4.5mm 5mm; background: var(--card); }
  .cmp.ins { border-color: var(--green-line); background: var(--green-soft); }
  .cmp-h { font-family: var(--sans); font-size: 8.5pt; color: var(--muted); font-weight: 700; letter-spacing: 0.02em; margin-bottom: 2mm; }
  .cmp.ins .cmp-h { color: var(--green2); }
  .cmp b { font-size: 13pt; font-weight: 700; display: block; margin-bottom: 1.5mm; color: var(--ink2); }
  .cmp.ins b { color: var(--green); }
  .cmp p { margin: 0; font-size: 9.5pt; line-height: 1.6; color: #334155; }
  .closing { margin: 5mm 0 0; font-size: 11pt; line-height: 1.8; color: #334155; }

  /* 보장 요약 */
  .policy { border: 0.3mm solid var(--green-line); border-radius: 3mm; padding: 4.5mm 5.5mm; display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 7mm; background: var(--green-soft); }
  .kv { display: flex; gap: 3mm; font-size: 10.5pt; border-bottom: 0.2mm dashed var(--green-line); padding-bottom: 1.6mm; }
  .kv span { color: var(--muted); width: 18mm; flex-shrink: 0; font-family: var(--sans); font-size: 9.5pt; }
  .kv b { color: var(--ink2); }
  .cov { grid-column: 1 / -1; margin: 1.5mm 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: 1.6mm 7mm; }
  .cov li { font-size: 10pt; padding-left: 5mm; position: relative; color: var(--ink); }
  .cov li:before { content: '✓'; position: absolute; left: 0; color: var(--green2); font-weight: 800; }
  .empty { grid-column: 1 / -1; font-size: 10pt; color: var(--muted); }

  /* 소개 ① */
  .story { margin: 0 0 4mm; font-size: 12pt; line-height: 1.95; color: #334155; }
  .story i { color: var(--brick); font-style: italic; }
  .vs { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 3mm; margin: 5mm 0; }
  .vs-card { border-radius: 3mm; padding: 4.5mm 5mm; }
  .vs-card.bad { background: #f1f5f9; border: 0.3mm solid var(--line); }
  .vs-card.good { background: var(--green-soft); border: 0.3mm solid var(--green-line); }
  .vs-h { font-family: var(--sans); font-size: 9.5pt; font-weight: 800; margin-bottom: 2.5mm; }
  .vs-card.bad .vs-h { color: var(--brick); }
  .vs-card.good .vs-h { color: var(--green); }
  .vs-card ul { margin: 0; padding-left: 4.5mm; }
  .vs-card li { font-size: 10pt; line-height: 1.75; color: #334155; }
  .vs-mid { text-align: center; font-size: 10pt; color: var(--muted); line-height: 1.3; }
  .vs-mid b { display: block; font-size: 14pt; color: var(--gold); font-weight: 700; margin-top: 1.5mm; }

  /* 소개 ② */
  .refer-p { margin: 4mm 0 5mm; font-size: 11pt; line-height: 1.85; color: #334155; }
  .refer { display: flex; gap: 6mm; align-items: stretch; }
  .refer .lines { flex: 1; display: grid; gap: 5.5mm; align-content: start; padding: 2mm 0; }
  .line { display: flex; gap: 3mm; font-size: 10pt; color: var(--muted); align-items: flex-end; font-family: var(--sans); }
  .line em { font-style: normal; color: var(--gold); font-weight: 800; width: 5mm; }
  .line span { flex: 1; border-bottom: 0.3mm solid var(--gold2); height: 6mm; }
  .qr { width: 33mm; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .qr img { width: 30mm; height: 30mm; border-radius: 2mm; background: #fff; padding: 1mm; border: 0.3mm solid var(--gold2); }
  .qr small { margin-top: 1.5mm; font-size: 7.8pt; color: var(--muted); line-height: 1.35; font-family: var(--sans); }
  .promise { margin-top: 6mm; background: var(--green-soft); border: 0.3mm solid var(--green-line); border-radius: 3mm; padding: 5mm 6mm; }
  .pr-h { font-size: 12pt; font-weight: 700; color: var(--green); margin-bottom: 2mm; }
  .promise p { margin: 0; font-size: 10.5pt; line-height: 1.8; color: #334155; }
  .fc { margin-top: auto; display: flex; align-items: center; justify-content: space-between; padding-top: 6mm; border-top: 0.3mm solid var(--line); }
  .fc .who { display: flex; align-items: center; gap: 4mm; color: var(--gold); }
  .fc .who-t b { font-size: 14pt; color: var(--ink2); }
  .fc .who-t span { font-family: var(--sans); font-size: 9pt; color: var(--muted); margin-left: 2mm; }
  .fc .who-t .tel { font-family: var(--sans); font-size: 10.5pt; margin-top: 1.5mm; margin-left: 0; font-weight: 700; color: var(--green); }
  .fc .sign { text-align: right; }
  .fc .sign span { display: block; font-family: var(--sans); font-size: 9pt; color: var(--muted); }
  .fc .sign b.hand { font-family: var(--hand); font-size: 28pt; color: var(--ink2); font-weight: 400; }

  @media screen { body { padding: 6mm 0; } .page { box-shadow: 0 2mm 9mm rgba(41,47,40,0.22); margin-bottom: 6mm; } }
  @media print { html, body { background: #fff; } body { padding: 0; } .page { box-shadow: none; margin: 0; } }
</style></head>
<body>${page1}${pageCeo}${page2}${pageAges}${page3}${page4}${page5}${pageTalk}${page6}</body></html>`
}
