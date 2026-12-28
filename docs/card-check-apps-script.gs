/**
 * SJ INVEST — 지점장 명함 QR '1분 무료체크' 통합 응답 시트 → SJ-OS 자동 전송
 * (통합 구글 시트: SJ-INVEST-팀-1분무료체크-통합응답 · 1DEM9IKcxNYBs8S4KY6SMlLIfdafrTSMi0z0evJBBkK4)
 *
 * ── 붙여넣을 곳 ────────────────────────────────────────────────────────────────
 *   통합 구글 시트 → 확장 프로그램 → Apps Script → 이 코드 전체를 붙여넣고 저장(💾).
 *
 * ── 설정 (1회) ────────────────────────────────────────────────────────────────
 *   1) 프로젝트 설정(⚙) → 스크립트 속성 → 속성 추가
 *        WEBHOOK_URL   = https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ingest-card-check-lead
 *        WEBHOOK_TOKEN = Supabase Edge Function 시크릿 CARD_CHECK_WEBHOOK_TOKEN 과 같은 값
 *      ※ 토큰은 코드에 적지 않는다 — PropertiesService(스크립트 속성)에만 보관한다.
 *   2) 편집기에서 installTriggers() 한 번 실행
 *        → 새 응답이 들어올 때마다 onFormSubmit 이 그 행을 실시간 전송한다.
 *   3) 이미 쌓인 응답이 있으면 backfillAllTabs() 한 번 실행
 *        → 11명 지점장 탭을 훑어 일괄 전송(같은 응답은 서버가 source_key 로 걸러 중복 저장하지 않는다).
 *   4) 설정 확인: showCardCheckConfig()
 *
 * ── 동작 ──────────────────────────────────────────────────────────────────────
 *   · 시트 탭 이름(sheet.getName())이 곧 담당 지점장 이름(owner_name) 이다.
 *   · 1행 머리글(타임스탬프 + 21개 항목)을 읽어 q1~q12 · 금액/내용 5칸 · 자유작성 · 성함 · 연락처 · 동의로 매핑한다.
 *   · 11명 전화번호·개별 폼 ID 는 아래 TEAM 표로 자동 매칭한다.
 *   · ⚠ 단순 트리거(트리거 없이 자동 실행)는 외부 요청 권한이 없어 실패한다 —
 *      반드시 installTriggers() 로 설치형 트리거를 만든다. (서버 멱등 저장이라 중복 전송돼도 안전)
 *   · Edge Function ingest-card-check-lead 는 Verify JWT OFF 로 배포해야 한다.
 */

var DEFAULT_WEBHOOK_URL = 'https://kmjnluubjgyxkppxxjel.supabase.co/functions/v1/ingest-card-check-lead';
var BATCH_SIZE = 200;

/** 담당 지점장 11명 — 통합 시트 탭 이름 = name */
var TEAM = [
  { name: '오창연', phone: '010-8466-1620', formId: '1e4DcSV2ie-wac1utnpnC021IurpPXhkaiAJLvCC50WQ' },
  { name: '박상원', phone: '010-5084-0557', formId: '1kgYqEJpq6RR8sDMRe6VczhQ3HmStnTLgjVoGGgmHEP8' },
  { name: '최재동', phone: '010-9372-0727', formId: '1kxX2VDltIyyZnCTiteJfFwYVaplM4YbjP9i-lPph8vM' },
  { name: '이민형', phone: '010-6626-5294', formId: '1YfAQsoHEtNPDyWdMJ4taGf_5Pn3QS-AiLQ8bBRrwUL0' },
  { name: '김관훈', phone: '010-4446-5399', formId: '1am8wAvL0ceZnHoqF58DZ9Swk_4aE3Vs-TuC721ITHSk' },
  { name: '전영수', phone: '010-7210-7849', formId: '1rfnyFxpeS-9vBgTcnPjsXotouU_oXEPifKuJ5_hKRlc' },
  { name: '신의진', phone: '010-2488-2583', formId: '1SmcF5F45_bOIo6h7PTj5bCbt6GRnSX8YjfMhjiaQBwM' },
  { name: '최제우', phone: '010-9128-3970', formId: '1-lcYQZGh2M5nc9K06CE5lM-JUrmyalJ-dQAONiyGgBY' },
  { name: '장한유', phone: '010-3311-1514', formId: '1L5RS5s65JYzKngk4D1bxHhN35-FnxQWbHwMgpNTT-4A' },
  { name: '이웅범', phone: '010-4782-9759', formId: '11xIqVAWfr-HnbFlh7djCeg-xo3kYBSNSuuh_4Xu4IIA' },
  { name: '유성광', phone: '010-9907-9610', formId: '1F_MnnHTS55hT48Iw6_PIU-nt1GwZWSg9DHvEnPBOda0' }
];

var CIRCLES = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫'];

/** 타임스탬프 다음 21개 항목의 기본 순서(머리글을 못 알아봤을 때 자리 순으로 대신 매핑) */
var FIELD_ORDER = [
  'q1', 'q1Detail', 'q2', 'q3', 'q4', 'q5', 'q5Detail', 'q6', 'q7', 'q8', 'q8Detail',
  'q9', 'q9Detail', 'q10', 'q10Detail', 'q11', 'q12', 'freeText', 'customerName', 'customerPhone', 'consent'
];

// ── 설정 · 진단 ────────────────────────────────────────────────────────────────

function cardCheckConfig_() {
  var props = PropertiesService.getScriptProperties();
  var url = String(props.getProperty('WEBHOOK_URL') || '').trim();
  var token = String(props.getProperty('WEBHOOK_TOKEN') || '').trim();
  if (!url || !token) {
    throw new Error(
      '스크립트 속성 WEBHOOK_URL · WEBHOOK_TOKEN 이 비어 있습니다. ' +
        '프로젝트 설정(⚙) → 스크립트 속성에서 먼저 설정하세요. (기본 주소: ' + DEFAULT_WEBHOOK_URL + ')'
    );
  }
  return { url: url, token: token };
}

/** 설정 상태 확인 — 토큰 값은 출력하지 않는다. */
function showCardCheckConfig() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('WEBHOOK_URL') || '';
  var token = props.getProperty('WEBHOOK_TOKEN') || '';
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'onFormSubmit';
  });
  console.log('WEBHOOK_URL: ' + (url || '(미설정)'));
  console.log('WEBHOOK_TOKEN: ' + (token ? '(설정됨 · 길이 ' + token.length + ')' : '(미설정)'));
  console.log('onFormSubmit 트리거: ' + triggers.length + '개');
  console.log('탭: ' + SpreadsheetApp.getActiveSpreadsheet().getSheets().map(function (s) { return s.getName(); }).join(', '));
  return { urlSet: Boolean(url), tokenSet: Boolean(token), triggers: triggers.length };
}

// ── 트리거 설치 ────────────────────────────────────────────────────────────────

/** 새 응답 실시간 전송용 설치형(onFormSubmit) 트리거를 1개만 남기고 다시 만든다. */
function installTriggers() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var old = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'onFormSubmit';
  });
  old.forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onFormSubmit').forSpreadsheet(ss).onFormSubmit().create();
  console.log('onFormSubmit 설치형 트리거 설치 완료 (' + ss.getName() + ')');
}

// ── 실시간 전송 (설치형 트리거) ────────────────────────────────────────────────

/**
 * 폼 응답이 추가되면 실행되는 설치형 트리거 핸들러.
 * e.range = 새로 추가된 응답 행. 그 행을 읽어 서버로 1건 전송한다.
 */
function onFormSubmit(e) {
  try {
    if (!e || !e.range) return;
    var sheet = e.range.getSheet();
    var row = e.range.getRow();
    if (row <= 1) return;
    if (!teamByName_(sheet.getName())) {
      console.warn('명함 무료체크 지점장 탭이 아니어서 건너뜀: ' + sheet.getName());
      return;
    }
    var keys = headerKeys_(sheet);
    var values = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];
    var lead = leadFromValues_(sheet, keys, values, row);
    if (!lead.submittedAt && !lead.customerName && !lead.customerPhone) return;
    var out = postLeads_([lead]);
    console.log('card-check 응답 1건 전송 — 새로 저장 ' + out.inserted + ' · 이미 있음 ' + out.skipped);
  } catch (err) {
    console.error('onFormSubmit 전송 실패: ' + (err && err.message ? err.message : err));
  }
}

// ── 기존 응답 일괄 전송(백필) ──────────────────────────────────────────────────

/**
 * 11명 지점장 탭의 모든 응답 행을 서버로 일괄 전송한다.
 * 같은 응답을 다시 보내도 서버가 source_key 로 걸러 중복 저장하지 않는다(멱등).
 * 실행 결과는 실행 로그(보기 → 로그)에 남는다.
 */
function backfillAllTabs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var total = { tabs: 0, rows: 0, inserted: 0, skipped: 0 };
  for (var i = 0; i < sheets.length; i += 1) {
    var sheet = sheets[i];
    var name = sheet.getName();
    if (!teamByName_(name)) continue;
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) continue;
    var lastCol = sheet.getLastColumn();
    var keys = headerKeys_(sheet);
    var values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    var leads = [];
    for (var r = 0; r < values.length; r += 1) {
      var lead = leadFromValues_(sheet, keys, values[r], r + 2);
      if (!lead.submittedAt && !lead.customerName && !lead.customerPhone) continue;
      leads.push(lead);
    }
    if (leads.length === 0) continue;
    var out = postLeads_(leads);
    total.tabs += 1;
    total.rows += leads.length;
    total.inserted += out.inserted;
    total.skipped += out.skipped;
    console.log(name + ' → ' + leads.length + '건 전송 · 새로 저장 ' + out.inserted + ' · 이미 있음 ' + out.skipped);
  }
  console.log('backfillAllTabs 완료 — ' + JSON.stringify(total));
  return total;
}

// ── 내부 도우미 ────────────────────────────────────────────────────────────────

function teamByName_(name) {
  var key = String(name || '').trim();
  for (var i = 0; i < TEAM.length; i += 1) {
    if (TEAM[i].name === key) return TEAM[i];
  }
  return null;
}

/** 1행 머리글 → 항목 키(q1, q1Detail, …, freeText, customerName, customerPhone, consent, timestamp) */
function headerKeys_(sheet) {
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var keys = [];
  for (var i = 0; i < headers.length; i += 1) {
    var key = classifyHeader_(headers[i]);
    if (!key) {
      if (i === 0) key = 'timestamp';
      else if (i - 1 < FIELD_ORDER.length) key = FIELD_ORDER[i - 1];
    }
    keys.push(key || '');
  }
  return keys;
}

function classifyHeader_(header) {
  var t = String(header || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (t.indexOf('타임스탬프') >= 0) return 'timestamp';
  for (var i = 0; i < CIRCLES.length; i += 1) {
    if (t.indexOf(CIRCLES[i]) >= 0) {
      var isDetail = t.indexOf('↳') >= 0;
      return (isDetail ? 'q' + (i + 1) + 'Detail' : 'q' + (i + 1));
    }
  }
  if (t.indexOf('가장 궁금한') >= 0 || t.indexOf('자유') >= 0) return 'freeText';
  if (t.indexOf('성함') >= 0 || t.indexOf('상호명') >= 0) return 'customerName';
  if (t.indexOf('연락') >= 0 && (t.indexOf('휴대폰') >= 0 || t.indexOf('번호') >= 0)) return 'customerPhone';
  if (t.indexOf('개인정보') >= 0 && t.indexOf('동의') >= 0) return 'consent';
  return '';
}

function cellText_(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Utilities.formatDate(value, 'Asia/Seoul', "yyyy-MM-dd'T'HH:mm:ssXXX");
  }
  return String(value).trim();
}

/** 셀 값(타임스탬프) → '2026-12-28T20:05:12+09:00' (한국 시간 ISO) */
function toIsoKst_(value) {
  var isoFmt = "yyyy-MM-dd'T'HH:mm:ssXXX";
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, 'Asia/Seoul', isoFmt);
  }
  var s = String(value || '').trim();
  if (!s) return '';
  // 구글 시트 표시 문자열: "2026. 12. 28 오후 8:05:12"
  var m = s.match(/^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(오전|오후)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    var hh = Number(m[5]);
    if (m[4] === '오후' && hh < 12) hh += 12;
    if (m[4] === '오전' && hh === 12) hh = 0;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, Number(m[6]), Number(m[7] || 0));
    return Utilities.formatDate(d, 'Asia/Seoul', isoFmt);
  }
  var d2 = new Date(s);
  if (!isNaN(d2.getTime())) return Utilities.formatDate(d2, 'Asia/Seoul', isoFmt);
  return '';
}

/** 시트 한 행(values) → 서버 payload 1건 */
function leadFromValues_(sheet, keys, values, rowNumber) {
  var sheetTab = sheet.getName();
  var member = teamByName_(sheetTab);
  var answers = {};
  var submittedAt = '';
  var customerName = '';
  var customerPhone = '';
  for (var c = 0; c < keys.length; c += 1) {
    var key = keys[c];
    if (!key) continue;
    var text = cellText_(values[c]);
    if (key === 'timestamp') {
      submittedAt = toIsoKst_(values[c]);
    } else if (key === 'customerName') {
      customerName = text;
    } else if (key === 'customerPhone') {
      customerPhone = text;
    } else {
      answers[key] = text;
    }
  }
  return {
    formId: member ? member.formId : '',
    sheetTab: sheetTab,
    ownerName: member ? member.name : sheetTab,
    ownerPhone: member ? member.phone : '',
    submittedAt: submittedAt,
    rowNumber: rowNumber,
    customerName: customerName,
    customerPhone: customerPhone,
    answers: answers
  };
}

/** 서버로 POST — BATCH_SIZE 건씩 나눠 보내고 { inserted, skipped } 합계를 돌려준다. */
function postLeads_(leads) {
  var out = { inserted: 0, skipped: 0 };
  if (!leads || leads.length === 0) return out;
  var cfg = cardCheckConfig_();
  for (var i = 0; i < leads.length; i += BATCH_SIZE) {
    var chunk = leads.slice(i, i + BATCH_SIZE);
    var res = UrlFetchApp.fetch(cfg.url, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-webhook-token': cfg.token },
      payload: JSON.stringify(chunk),
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    var bodyText = res.getContentText() || '';
    if (code < 200 || code >= 300) {
      // 토큰·고객 정보는 오류 메시지에 남기지 않는다.
      throw new Error('웹훅 전송 실패 HTTP ' + code + ' · ' + bodyText.slice(0, 200));
    }
    var body = {};
    try {
      body = JSON.parse(bodyText);
    } catch (ignore) {
      body = {};
    }
    out.inserted += Number(body.inserted || 0);
    out.skipped += Number(body.skipped || 0);
  }
  return out;
}
