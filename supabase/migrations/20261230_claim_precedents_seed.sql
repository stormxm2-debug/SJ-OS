-- SJ INVEST — 판례·분쟁조정 처음 목록 (승인 대기)
--
-- 2026-12-30 조사: 검색 결과 요약(뉴스·법률 해설)에서 모은 것이라 원문을 직접 읽어 확인하지 못했다(verified=false).
-- 모두 status='pending' 으로 넣는다 — 대표·관리자가 원문과 대조해 [승인]한 것만 청구비서 AI가 쓴다.
-- 같은 사건번호·같은 제목이 이미 있으면 넣지 않는다(다시 실행해도 안전).

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '유사암 vs 일반암', '갑상선암 림프절전이 원발부위 조항 설명의무', '판례', '대법원 2023다250746', '2025-03-13', '갑상선암(소액암) 진단 후 림프절 전이(C77)가 확인되어 일반암진단비를 청구. 약관의 원발부위 기준 분류조항(전이암을 원발암 기준으로 분류)이 쟁점. 원심은 청구 기각.', '원발부위 기준 분류조항은 보험금 지급 범위에 직결되는 핵심사항으로 명시·설명의무 대상이며 금감원 행정지도·업계 관행으로도 면제되지 않음. 설명 없었다면 일반암 기준 지급하되 기지급 갑상선암 보험금과 이중지급은 아님(차액). 원심 파기환송.', true, array['갑상선암','림프절전이','원발부위기준','설명의무','일반암진단비','차액지급']::text[], 'https://www.lawtimes.co.kr/news/articleView.html?idxno=219103', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2023다250746'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '유사암 vs 일반암', '갑상선암 전이 일반암진단비 차액만 지급', '판례', '대법원 2023다245058', '2025-04-03', '갑상선암 진단비(소액암 특약 300만원)를 받은 뒤 림프절 전이로 주계약 일반암진단비(4,000만원) 전액을 청구. 원심은 일반암진단비 전액 지급 인정.', '평균적 고객 기준의 객관적 약관해석상 일반암·소액암 보험금 중복지급은 인정되지 않아 기지급 갑상선암 진단비를 공제한 3,700만원만 지급. 이를 초과한 원심 부분 파기(차액 지급은 인정).', true, array['갑상선암','림프절전이','일반암진단비','소액암','차액지급','중복지급']::text[], 'https://korea.legal/wiki/%EA%B0%91%EC%83%81%EC%84%A0%EC%95%94%EC%9D%B4-%EB%A6%BC%ED%94%84%EC%A0%88%EB%A1%9C-%EC%A0%84%EC%9D%B4%EB%90%90%EC%9D%84-%EB%95%8C-%EB%B3%B4%ED%97%98%EC%82%AC%EC%9D%98-%EC%95%BD/', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2023다245058'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '유사암 vs 일반암', '점막내암은 상피내암 아님(일반암 인정)', '판례', '대법원 2010다71158', '2010-12-09', '대장 병변이 점막내 암종으로 진단되어 일반암 보험금 청구. 보험사는 약관상 ''상피내암''에 해당한다며 감액 주장.', '약관의 ''상피내암''은 다의적이므로 작성자 불이익 원칙에 따라 점막내 암종을 제외한 상피내 암종만 상피내암에 해당한다고 제한 해석. 점막내암은 일반암으로 보아 보험사 상고 기각.', true, array['대장점막내암','상피내암','제자리암','작성자불이익','일반암진단비']::text[], 'https://www.law.go.kr/LSW/precInfoP.do?precSeq=150034', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2010다71158'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '유사암 vs 일반암', '대장 점막내 암종 KCD 기준 암 해당', '판례', '대법원 2009다60305', '2010-12-09', '구불결장 점막고유층에 국한된 병변(점막내 암종)에 대해 일반암인지 상피내암인지 다툰 사안.', '약관이 따르는 한국표준질병사인분류 기준상 점막내 암종은 상피내암이 아닌 암으로 볼 수 있음을 인정(의료계 일부가 상피내 암종으로 분류하는 견해도 언급). 2010다71158과 같은 날 같은 취지.', true, array['대장점막내암','상피내암','KCD','일반암진단비']::text[], 'https://www.law.go.kr/LSW//precInfoP.do?precSeq=147390', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2009다60305'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '유사암 vs 일반암', '1cm 미만 직장 유암종도 약관상 암', '판례', '대법원 2017다256828', '2018-07-24', '대장내시경 중 직장 1cm 미만 용종(유암종·신경내분비종양) 절제, 주치의가 ''직장의 악성 신생물'' 진단. 보험사는 경계성종양이라며 다툼.', '약관이 ''암''을 KCD상 악성 신생물로 정의하고 KCD 기준상 악성 신생물로 해석할 수 있으므로, 다의적이면 고객에게 유리하게 해석해 약관상 암에 해당. 다르게 본 원심 파기환송.', true, array['직장유암종','신경내분비종양','경계성종양','작성자불이익','일반암진단비']::text[], 'https://m.cafe.daum.net/insuranceprofit/Ctal/72', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2017다256828'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '수술의 정의', '폐색전술도 약관상 수술(넓은 의미)', '판례', '대법원 2010다28208', '2010-07-22', '암보험 피보험자가 폐색전술을 받고 수술보험금 청구. 원심은 표준화된 수술이 아니라며 수술 불인정.', '약관이 수술을 ''의료계에서 표준적으로 인정되는 수술''로 제한하지 않았으므로 폐색전술은 약관상 ''수술''에 해당하고, 이는 작성자 불이익 원칙에도 부합. 원심 파기.', true, array['폐색전술','수술정의','작성자불이익','수술보험금','시술']::text[], 'https://www.lawtimes.co.kr/news/articleView.html?idxno=53715', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2010다28208'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '수술의 정의', '조영술·체외충격파·주입·흡인은 수술 아님', '기준', null, '2024-12-16', '금감원 수술보험 분쟁사례 기반 소비자 유의사항. 약관 수술정의(기구로 생체에 절단·절제 등 조작)에 맞는지가 쟁점.', '관상동맥 조영술, 체외충격파 치료술, 아바스틴 주입술·자가골수 흡인농축물 주사 등 주입·흡인 행위는 명칭에 ''술''이 있어도 수술정의에 해당하지 않아 부지급 가능. 수술분류표 열거 상품은 상품별로 결론이 다름.', false, array['수술정의','관상동맥조영술','체외충격파','주입술','흡인','수술분류표']::text[], 'https://dailymedi.com/news/news_view.php?wr_id=919722', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '조영술·체외충격파·주입·흡인은 수술 아님'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '수술의 정의', '고위험군 갑상선결절 고주파절제술=수술(소비자원)', '분쟁조정', null, null, '협심증 환자가 갑상선결절 고주파절제술을 받고 수술보험금 청구, 보험사 거절. 한국소비자원 소비자분쟁조정위원회 사안(금감원 아님, 2018년 보도).', '고위험군 환자에게 고주파절제술이 표준적 치료였고, 수술정의가 없는 약관은 판례상 고주파절제술을 넓은 의미의 수술로 보며, 면책인 흡인·천자에 해당하지 않으므로 지급 결정.', true, array['고주파절제술','갑상선결절','수술정의','소비자분쟁조정위원회','수술보험금']::text[], 'https://dailypharm.com/user/news/88273', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '고위험군 갑상선결절 고주파절제술=수술(소비자원)'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '입원 필요성', '항암치료에 필수적 입원은 암 직접치료 입원', '판례', '대법원 2016다230164', null, '항암치료 기간 중 요양병원 등 입원에 대해 ''암의 치료를 직접 목적으로 하는 입원''인지 다툼.', '동일한 항암치료가 일정기간 계속될 때 그 사이 후유증 치료·체력회복 입원이 포함돼도 계속되는 항암치료에 필수불가결하면 암 직접치료 목적 입원에 해당(입원일당 지급). 2013다9444 등 종전 판례와 달리 본 것으로 소개됨.', true, array['요양병원','암입원일당','직접치료목적','항암치료','입원필요성']::text[], 'https://m.cafe.daum.net/insuranceprofit/Ctal/210?svc=AXZ', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2016다230164'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '입원 필요성', '입원 불필요 입증책임은 보험사', '판례', '서울중앙지방법원 2023나50303', null, '보험사가 환자의 입원이 불필요했다며 다툰 사건(1·2심).', '1·2심 모두 환자 승소, 보험사 청구 기각. 입원치료가 불필요했다는 점은 보험사가 입증해야 한다고 판시.', true, array['입원필요성','입증책임','입원보험금','채무부존재']::text[], 'https://www.lawtalk.co.kr/case-lenses/41754', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '서울중앙지방법원 2023나50303'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '입원 필요성', '하지정맥류 카테터 시술 입원 필요성 부정', '판례', '대법원 2026다202566', '2026-06-11', '하지정맥류에 정맥 내 카테터 삽입 시술 후 입원보험금 청구. 보험사가 입원 불필요를 이유로 채무부존재 확인 소송 제기.', '대법원 3부가 심리불속행으로 보험사 승소 원심 확정(별도 법리판단 없음). 의료계는 레이저·고주파 등 다른 방법까지 일반화하면 안 된다고 반발. 개별 사안 판결로 볼 것.', false, array['하지정맥류','카테터','입원필요성','심리불속행','실손입원의료비']::text[], 'https://www.hankyung.com/article/2026072299871', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2026다202566'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '통원 vs 입원', '백내장 수술 6시간 체류만으론 입원 아님', '판례', '대법원 2022다216749', '2022-06-16', '실손 가입자가 백내장 수술 후 입원의료비 청구. 6시간 이상 입원실 체류·관찰 여부 등 입원 해당성이 쟁점.', '입원 여부는 체류시간뿐 아니라 환자 증상, 의료진의 구체적 관찰·처치, 부작용 등 실질적 입원치료 필요성을 종합 판단. 일반적 백내장 수술은 입원치료로 보기 어렵다며 보험사 승소 원심 확정(통원 한도 지급).', false, array['백내장','6시간','입원vs통원','실손입원의료비','입원필요성']::text[], 'https://www.newsis.com/view/NISX20250310_0003092376', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2022다216749'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '통원 vs 입원', '신경성형술 입원 불인정 시 통원 처리', '기준', null, '2025-07-16', '금감원 실손 비급여 주요 분쟁사례 안내. 신경성형술 후 입원의료비 청구 사례.', '입원 필요성이 인정되지 않으면 신경성형술은 통원으로 처리되어 통원 한도만 보상(예: 200만원 시술 시 입원 인정 약 150만원, 불인정 약 30만원).', false, array['신경성형술','입원vs통원','실손','입원필요성','비급여']::text[], 'https://www.khan.co.kr/article/202507152035035', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '신경성형술 입원 불인정 시 통원 처리'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '재진단암·전이암', '원발암 설명 없으면 일반암 추가지급(금감원)', '기준', null, null, '대법원 2023다250746 후속으로 금감원이 소액암(갑상선암 등)에서 전이된 암의 보험금 처리 점검.', '상품설명서에 원발암 기준 분류 설명이 없는 계약은 일반암 보험금(차액)과 지연이자를 소급 추가지급하도록 보험사에 요구. 상품설명서에 원발암 기준이 명확히 기재된 계약은 제외될 가능성.', true, array['전이암','원발암','소액암','소급지급','설명의무','일반암진단비']::text[], 'https://v.daum.net/v/XkSKAKiPtd', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '원발암 설명 없으면 일반암 추가지급(금감원)'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '뇌혈관·심장 진단기준', '열공성 뇌경색도 뇌경색증(I63) 해당', '판례', null, null, '열공성 뇌경색 진단에 대해 보험사가 약관상 뇌경색증(I63)이 아니라며 진단비 거절(서울고등법원, 2012년 보도).', '약관 조항의 뜻이 명백하지 않으므로 작성자 불이익 원칙에 따라 I63(뇌경색증)에 해당한다고 해석, 보험금 지급.', true, array['열공성뇌경색','I63','뇌졸중진단비','작성자불이익']::text[], 'https://www.lawtimes.co.kr/news/articleViewAmp.html?idxno=69158', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '열공성 뇌경색도 뇌경색증(I63) 해당'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '뇌혈관·심장 진단기준', '부검 없는 ''추정'' 심근경색 사망은 부지급', '판례', null, null, '피보험자 돌연사 후 의사가 검안만으로 사인을 급성심근경색(허혈성심장질환) ''추정''으로 사망진단서 작성. 허혈성심장질환 진단비 청구(서울중앙지법 민사48단독, 2026.7 보도).', '부검이 없어 진단의 확실성이 떨어지므로 사망원인이 진단비 지급사유에 해당한다고 볼 수 없다며 원고 패소.', false, array['급성심근경색','허혈성심장질환','추정진단','부검','진단확정']::text[], 'https://www.newsis.com/view/NISX20260706_0003697449', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '부검 없는 ''추정'' 심근경색 사망은 부지급'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '후유장해 판정', '여러 장해 지급률은 원칙적으로 합산', '판례', '대법원 2013다90907', null, '피보험자에게 여러 부위 후유장해가 남았는데 원심이 가장 높은 지급률 하나만 적용(2016년 선고).', '약관 취지상 각 장해의 지급률을 원칙적으로 합산해야 하므로 최고 지급률만 택한 원심 판단은 받아들이기 어렵다는 취지.', true, array['후유장해','지급률','합산','장해분류표']::text[], 'https://scourt.go.kr/sjudge/1477906404344_183324.pdf', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2013다90907'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '상해 vs 질병', '감액약관 없으면 기왕증 기여도 공제 불가', '판례', '대법원 2000다18752', '2002-03-29', '상해 부위에 퇴행성 병변(기왕증)이 있었다며 보험사가 기여도만큼 상해보험금 감액 주장.', '기왕증이 사고 발생·확대에 기여했다는 이유로 감액하는 약관이 따로 있다는 증거가 없으므로 감액 주장을 배척한 원심 정당. 약관 근거 없는 기왕증 감액은 불가.', true, array['기왕증','기여도','퇴행성','상해보험금','감액약관']::text[], 'https://www.nepla.ai/case/%EB%8C%80%EB%B2%95%EC%9B%90/2000%EB%8B%A418752', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2000다18752'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '상해 vs 질병', '기왕증 감액 약관 있으면 감액 가능', '판례', '대법원 2008다44689, 44696', '2009-11-26', '상해보험 약관에 기왕증 영향으로 상해가 중하게 된 경우 감액한다는 규정이 있는 사안. 여러 차례 후유장해 판정·지급률 합산도 다툼.', '약관에 기왕증 감액 규정이 있으면 보험자는 그에 따라 감액 지급할 수 있음(판시사항 1). 원심 일부 파기, 광주고법 환송.', false, array['기왕증','감액약관','상해보험','후유장해']::text[], 'https://www.law.go.kr/LSW/precInfoP.do?precSeq=143353', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2008다44689, 44696'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '상해 vs 질병', '의료과실 사망도 상해(외래성 인정)', '분쟁조정', null, '2025-11', '1차 병원 수술 후 사망, 병원은 의료과실 인정. 보험사는 예상 가능한 수술 부작용이라며 상해사망보험금 거절(금감원 주요 분쟁사례 안내).', '의료과실은 외부로부터의 우연한 돌발적 사고로 약관상 상해에 해당해 지급해야 함. 치료시기를 놓친 부작위 과실도 외래성 인정 가능(서울고법 판결·대법원 확정 인용).', true, array['의료과실','상해사망','외래성','부작위','상해vs질병']::text[], 'https://biz.sbs.co.kr/amp/article/20000270433', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '의료과실 사망도 상해(외래성 인정)'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '고지의무 해지 한계', '인과관계 부존재는 계약자가 증명', '판례', '대법원 2024다272941', '2025-01-09', '백혈병 진단 피보험자가 청약 시 입원·질병의심소견 여부를 사실과 다르게 고지. 원심은 상법 655조 단서(인과관계 없음)를 적용해 지급 인정.', '고지의무 위반 사실이 보험사고 발생에 영향을 미치지 않았다는 점은 보험계약자 측이 증명해야 단서가 적용됨. 원심 파기환송.', false, array['고지의무위반','인과관계','상법655조','증명책임','백혈병']::text[], 'https://www.lawtimes.co.kr/news/articleView.html?idxno=205137', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2024다272941'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '고지의무 해지 한계', '인과관계 없어도 해지는 가능(보험금과 별개)', '판례', '대법원 2010다25353', '2010-07-22', '고혈압 투약 사실 미고지 후 백혈병 발병. 백혈병과 고지 위반 사이 인과관계는 인정되지 않음.', '인과관계가 없더라도 보험자는 상법 651조에 따라 계약을 해지할 수 있고, 이는 655조 단서에 따라 그 사고의 보험금 지급책임을 지는 것과 별개. 해지 유효.', false, array['고지의무위반','인과관계','계약해지','상법651조','상법655조']::text[], 'https://law.go.kr/LSW/precInfoP.do?precSeq=145259', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2010다25353'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '고지의무 해지 한계', '3년 제척기간 지나면 고지위반 해지 불가', '판례', '대법원 2024다219766', '2024-06-27', '계약자가 피보험자 직업을 실제보다 위험이 낮게 고지. 상법 651조 해지권 제척기간 3년 경과 후 보험사가 652조 통지의무 위반으로 해지 시도.', '고지의무는 계약 당시 사실, 통지의무는 계약 후 위험의 새로운 변경·증가에 관한 것으로 구별됨. 제척기간 경과로 고지의무 위반 해지를 할 수 없게 된 경우 같은 사실로 통지의무 해지를 주장할 수 없다는 취지.', true, array['고지의무','제척기간','3년','통지의무','직업고지']::text[], 'https://www.lawtimes.co.kr/news/210537', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '대법원 2024다219766'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '고지의무 해지 한계', '추적관찰 혈액검사는 ''추가검사'' 아님', '분쟁조정', '금융분쟁조정위원회 의결안건 제2026-8호', '2026-07-24', '유병자(간편심사)보험 가입 전 골수검사 이상 없었고 혈소판 수치 확인 위한 일반 혈액검사 권유받음. 보험사는 ''추가검사 필요소견'' 미고지로 해지.', '혈소판 수치 추이를 보는 추적(경과)관찰로 청약서상 추가검사(이상소견 후 정확한 진단을 위한 검사)에 해당하지 않음. 치료·처방 없고 수치 안정적. 보험금 지급 조정.', true, array['간편심사보험','유병자보험','추가검사','추적관찰','고지의무']::text[], 'https://www.newsis.com/view/NISX20260727_0003724388', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '금융분쟁조정위원회 의결안건 제2026-8호'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '고지의무 해지 한계', '임상시험 참여 입원은 질병 입원 아님', '분쟁조정', '금융분쟁조정위원회 의결안건 제2026-9호', '2026-07-24', '가입 전 3년 내 신약 임상시험 참여를 위해 1박2일씩 2회 입원. 보험사는 질병 입원 미고지로 해지·거절.', '입원 목적이 치료가 아닌 임상시험·검사였고 당시 병증이 통원으로 관리 가능했으며 입원기록지·진단서로 확인되므로 고지 대상 ''질병으로 인한 입원''이 아님. 보험금 지급 조정.', true, array['간편심사보험','임상시험','입원','고지의무','유병자보험']::text[], 'https://www.newsis.com/view/NISX20260727_0003724388', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (case_no = '금융분쟁조정위원회 의결안건 제2026-9호'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '실손 비급여 치료목적', '비만 위소매절제술·삭센다는 실손 제외', '기준', null, '2025-07-16', '금감원 실손 주요 분쟁사례 안내. 비만 치료 목적 위소매절제술, 삭센다·위고비 약제비 청구 사례.', '비만 진료는 건보 비급여 대상이라 실손 약관상 보상 제외 가능. 다만 비만 합병증(고혈압·당뇨 등) 치료 목적이 명확하고 요양급여 기준에 부합하면 보상 가능.', false, array['실손','비만치료','삭센다','위소매절제술','치료목적']::text[], 'https://www.khan.co.kr/article/202507152035035', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '비만 위소매절제술·삭센다는 실손 제외'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '실손 비급여 치료목적', '체외충격파 실손 분쟁조정기준(연 12회)', '기준', null, '2026-07-01', '금감원이 2026년 6월 체외충격파 치료 실손 분쟁조정기준 마련, 7월 1일 시행 발표.', '7개 지정 부위 질환 치료에 한해 연간 12회(부위당 6회, 주 1회) 이내로 보상 인정하는 방향. 기준 초과 반복 치료는 분쟁 시 부지급 가능.', false, array['체외충격파','실손','분쟁조정기준','횟수제한','비급여']::text[], 'https://biz.sbs.co.kr/amp/article/20000318671', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '체외충격파 실손 분쟁조정기준(연 12회)'));

insert into public.claim_precedents (issue, title, source_type, case_no, decided_at, summary, holding, favorable, keywords, source_url, status, origin, verified)
select '간병인·입원일당', '간병인사용일당은 유상간병 증빙 필수', '기준', null, '2025-04', '골절 입원자가 간병업체 유상간병을 이용했으나 비용 지급내역이 확인되지 않아 간병인 사용일당 거절된 금감원 민원사례.', '간병인 사용일당은 간병을 받은 사실만으로 지급되지 않고 유상 간병서비스 이용·비용 지급 증빙이 필요. 간호간병통합서비스(급여)는 사적 간병이 아니어서 지급이 제한될 수 있음.', false, array['간병인사용일당','유상간병','간호간병통합서비스','증빙','요양병원']::text[], 'https://v.daum.net/v/20250409071443982?f=p', 'pending', 'seed', false
where not exists (select 1 from public.claim_precedents where (title = '간병인사용일당은 유상간병 증빙 필수'));

