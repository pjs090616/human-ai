#!/usr/bin/env node
/*
 * 휴먼AI — 로직 단위 테스트 (Node, 외부 의존성 없음)
 * 실행: node tests/logic_test.js
 */
'use strict';

const path = require('path');
const Logic = require(path.join(__dirname, '..', 'js', 'logic.js'));
const StoreModule = require(path.join(__dirname, '..', 'js', 'store.js'));
const DemoStore = StoreModule.DemoStore;
const Shared = StoreModule.Shared;

let passed = 0;
const failures = [];

function check(cond, label, extra) {
  if (cond) { passed++; console.log('  ✓ ' + label); }
  else { failures.push(label + (extra !== undefined ? '  [' + extra + ']' : '')); console.log('  ✗ ' + label + (extra !== undefined ? '  [' + extra + ']' : '')); }
}
function eq(actual, expected, label) {
  check(actual === expected, label, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function section(t) { console.log('\n■ ' + t); }

// ───────────────────────────── 1. 입력 검증
section('1. 질문/답장/알바명 검증');
let v = Logic.validateQuestion('');
eq(v.ok, false, '빈 질문 거부'); eq(v.code, 'empty', '빈 질문 코드=empty');
eq(Logic.validateQuestion('   \n\t ').ok, false, '공백만 있는 질문 거부');
v = Logic.validateQuestion('가'.repeat(300)); eq(v.ok, true, '질문 300자 허용');
v = Logic.validateQuestion('가'.repeat(301)); eq(v.ok, false, '질문 301자 거부'); eq(v.code, 'too_long', '301자 코드=too_long');
v = Logic.validateQuestion('  오늘 저녁 뭐 먹지?  '); eq(v.ok, true, '정상 질문 허용'); eq(v.value, '오늘 저녁 뭐 먹지?', '앞뒤 공백 정리');
eq(Logic.validateQuestion('점심 2시에 뭐 먹지?').ok, true, '숫자 포함 정상 질문 허용');
eq(Logic.validateReply('A').ok, true, '1자 답장 허용');
eq(Logic.validateReply('가'.repeat(500)).ok, true, '답장 500자 허용');
v = Logic.validateReply('가'.repeat(501)); eq(v.ok, false, '답장 501자 거부'); eq(v.code, 'too_long', '답장 501자 코드=too_long');

section('2. 욕설 · 개인정보(PII) 필터');
eq(Logic.containsProfanity('이 시발 진짜'), true, '욕설 감지 (시발)');
eq(Logic.containsProfanity('시 발'), true, '띄어쓴 욕설 감지 (시 발)');
eq(Logic.containsProfanity('너 병신이야?'), true, '욕설 감지 (병신)');
eq(Logic.containsProfanity('what the fuck'), true, '영어 욕설 감지 (fuck)');
eq(Logic.containsProfanity('class assignment'), false, '영어 일반 단어(class) 오탐 없음');
eq(Logic.containsProfanity('오늘 날씨 좋다'), false, '정상 문장 통과');
eq(Logic.containsProfanity('이치카 너무 좋아'), false, '팬덕질 문장 통과');

v = Logic.validateQuestion('내 번호 010-1234-5678 로 연락해'); eq(v.ok, false, '전화번호(하이픈) 차단'); eq(v.code, 'pii', '전화번호 코드=pii');
eq(Logic.validateQuestion('01012345678').ok, false, '전화번호(하이픈 없음) 차단');
eq(Logic.validateQuestion('010 1234 5678').ok, false, '전화번호(공백) 차단');
eq(Logic.validateQuestion('메일은 someone@example.com 이에요').ok, false, '이메일 차단');
eq(Logic.validateQuestion('주민번호 990101-1234567').ok, false, '주민번호 차단');
eq(Logic.detectPII('010-1234-5678').type, 'phone', 'detectPII type=phone');
eq(Logic.detectPII('abc@daum.net').type, 'email', 'detectPII type=email');
eq(Logic.detectPII('990101-1234567').type, 'resident', 'detectPII type=resident');
eq(Logic.detectPII('오늘 3시에 2명 만나').pii, false, '일반 숫자 오탐 없음');
eq(Logic.validateReply('제 번호는 010-9999-8888 입니다').code, 'pii', '답장에도 PII 차단');
eq(Logic.validateQuestion('시발 010-1234-5678').code, 'profanity', '욕설+PII는 욕설 먼저 차단');

eq(Logic.validateAlias('알바 #402').ok, true, '알바명 정상');
v = Logic.validateAlias(''); eq(v.ok, false, '빈 알바명 거부');
v = Logic.validateAlias('가나다라마바사아자차카타파'); eq(v.ok, false, '알바명 13자 거부'); eq(v.code, 'too_long', '알바명 길이 코드=too_long');
eq(Logic.validateAlias('가나다라마바사아자차카타').ok, true, '알바명 12자 허용');
eq(Logic.validateAlias('시발알바').ok, false, '알바명 욕설 거부');
eq(Logic.validateAlias('010-1234-5678').ok, false, '알바명 전화번호 거부');

// ───────────────────────────── 3. 쿨다운
section('3. 쿨다운');
let cd = Logic.checkCooldown(1000, 5000, 10000);
eq(cd.ok, false, '쿨다운 중 차단'); eq(cd.remainingMs, 6000, '남은 시간 6000ms'); eq(cd.seconds, 6, '남은 초 6초');
eq(Logic.checkCooldown(1000, 11000, 10000).ok, true, '정확히 10초 지나면 허용');
eq(Logic.checkCooldown(0, 100, 10000).ok, true, '기록 없으면 즉시 허용');
eq(Logic.checkCooldown(1000, 4000, 3000).ok, true, '답장 쿨다운 3초 경과 허용');
eq(Logic.checkCooldown(1000, 3999, 3000).ok, false, '답장 쿨다운 1ms 부족 차단');

// ───────────────────────────── 4. 시간 표시
section('4. 대기 시간 표시');
const T0 = 1766880000000;
eq(Logic.formatWait(T0, T0 + 30000), '방금 전', '30초 → 방금 전');
eq(Logic.formatWait(T0, T0 + 60000), '1분 대기 중', '1분 → 1분 대기 중');
eq(Logic.formatWait(T0, T0 + 180000), '3분 대기 중', '3분 → 3분 대기 중');
eq(Logic.formatWait(T0, T0 + 7200000), '2시간 대기 중', '2시간 대기 중');
eq(Logic.formatWait(T0, T0 + 2 * 86400000), '2일 대기 중', '2일 대기 중');
eq(Logic.formatWait(T0 + 5000, T0), '방금 전', '미래 시간이어도 음수 없음');

// ───────────────────────────── 5. 투표 통계
section('5. 투표 통계');
let st = Logic.computeVoteStats({ fooled: 0, human: 0 });
eq(st.total, 0, '표 0개 total=0'); eq(st.fooledPct, 0, '표 0개 fooledPct=0'); eq(st.humanPct, 0, '표 0개 humanPct=0');
st = Logic.computeVoteStats({ fooled: 34, human: 6 });
eq(st.total, 40, '34+6=40'); eq(st.fooledPct, 85, '85% 속음'); eq(st.humanPct, 15, '15% 사람');
st = Logic.computeVoteStats({ fooled: 1, human: 2 });
eq(st.fooledPct + st.humanPct, 100, '백분율 합 100'); eq(st.fooledPct, 33, '1/3=33%');
st = Logic.computeVoteStats(null);
eq(st.total, 0, 'votes null 안전');

// ───────────────────────────── 6. 피드 정렬
section('6. 피드 정렬');
const feed = [
  { id: 'a', status: 'answered', createdAt: 100, reply: { createdAt: 150, votes: { fooled: 5, human: 5 } } },   // total 10, fooled 5
  { id: 'b', status: 'answered', createdAt: 200, reply: { createdAt: 250, votes: { fooled: 3, human: 1 } } },   // total 4, fooled 3
  { id: 'c', status: 'answered', createdAt: 50,  reply: { createdAt: 60,  votes: { fooled: 20, human: 10 } } }, // total 30, fooled 20
  { id: 'w', status: 'waiting', createdAt: 999, claim: null, reply: null }
];
eq(Logic.sortFeed(feed, 'latest').map(x => x.id).join(','), 'b,a,c', '최신순');
eq(Logic.sortFeed(feed, 'fooled').map(x => x.id).join(','), 'c,a,b', '제일 속인 순 (속았다 표 수)');
eq(Logic.sortFeed(feed, 'popular').map(x => x.id).join(','), 'c,a,b', '인기순 (총 표 수)');
eq(feed[0].id, 'a', '원본 배열 비변경');
eq(Logic.sortFeed(feed, 'latest').length, 3, '대기 질문은 피드에서 제외');
eq(Logic.sortFeed([], 'latest').length, 0, '빈 목록 안전');

// ───────────────────────────── 7. 점유(claim) 잠금
section('7. 점유(claim) 잠금 · 60초(1분) TTL');
const now = 1000000;
eq(Logic.LIMITS.CLAIM_TTL_MS, 60000, '점유 TTL = 60000ms (60초)');
eq(Logic.isClaimActive({ by: 'u1', at: now - 59999 }, now), true, '59.999초 유효');
eq(Logic.isClaimActive({ by: 'u1', at: now - 60000 }, now), false, '60초 정확히 만료');
eq(Logic.isClaimActive({ by: 'u1', at: now - 120000 }, now), false, '120초(구 TTL)도 당연히 만료');
eq(Logic.isClaimActive(null, now), false, 'claim 없음');
eq(Logic.isClaimActive({ by: 'u1' }, now), false, 'at 없음');
const wq = (claim) => ({ id: 'q1', status: 'waiting', claim });
eq(Logic.claimState(wq(null), 'me', now), 'free', '점유 없음 → free');
eq(Logic.claimState(wq({ by: 'me', at: now - 1000 }), 'me', now), 'mine', '내 점유 → mine');
eq(Logic.claimState(wq({ by: 'other', at: now - 1000 }), 'me', now), 'other', '남의 유효 점유 → other');
eq(Logic.claimState(wq({ by: 'other', at: now - 60001 }), 'me', now), 'free', '남의 만료 점유(60초) → free');
eq(Logic.claimState(wq({ by: 'other', at: now - 120001 }), 'me', now), 'free', '남의 만료 점유(120초) → free');
eq(Logic.claimState({ id: 'q', status: 'answered' }, 'me', now), 'answered', '답변 완료 질문 → answered');

// ───────────────────────────── 8. 대시보드 통계
section('8. AI 싱크로율 대시보드');
const dashQs = [
  { id: '1', status: 'answered', reply: { authorId: 'me', votes: { fooled: 8, human: 2 } } },
  { id: '2', status: 'answered', reply: { authorId: 'me', votes: { fooled: 7, human: 3 } } },
  { id: '3', status: 'answered', reply: { authorId: 'other', votes: { fooled: 50, human: 0 } } },
  { id: '4', status: 'waiting', reply: null }
];
let tl = Logic.tallySync(dashQs, 'me');
eq(tl.answeredCount, 2, '내가 답한 질문 2');
eq(tl.fooledCount, 15, '속인 횟수 15');
eq(tl.totalVotes, 20, '내 답장 총 표 20');
eq(tl.syncRate, 75, 'AI 싱크로율 75%');
eq(Logic.tallySync([], 'me').syncRate, 0, '답장 없을 때 싱크로율 0%');
eq(Logic.tallySync([{ reply: { authorId: 'me', votes: { fooled: 0, human: 0 } } }], 'me').syncRate, 0, '표 없을 때 0%');
eq(Logic.tallySync(dashQs, 'nobody').answeredCount, 0, '다른 클라이언트는 0');

// ───────────────────────────── 9. 🎟️ 질문권(티켓) 시스템
section('9. 질문권 기본 · 소모/충전/상한');
eq(Logic.LIMITS.INITIAL_TICKETS, 2, '초기 질문권 2장');
eq(Logic.LIMITS.MAX_TICKETS, 10, '최대 10장');
eq(Logic.normalizeTickets(5), 5, 'normalize 5');
eq(Logic.normalizeTickets(-3), 0, '음수 → 0');
eq(Logic.normalizeTickets(99), 10, '상한 10 초과 → 10');
eq(Logic.normalizeTickets('abc'), 0, 'NaN → 0');

const qs = [
  { id: '1', status: 'waiting', askedBy: 'me' },
  { id: '2', status: 'waiting', askedBy: 'other' },
  { id: '3', status: 'waiting', askedBy: 'other' },
  { id: '4', status: 'answered', askedBy: 'other' }
];
eq(Logic.countWaitingOthers(qs, 'me'), 2, '내 질문 제외한 대기 질문 2');
eq(Logic.countWaitingOthers([{ status: 'waiting', askedBy: 'me' }], 'me'), 0, '내 질문만 있으면 0');

let dec = Logic.canAskQuestion(0, 0);
eq(dec.ok, true, '대기 질문 0개면 티켓 0장도 무료 질문 가능'); eq(dec.free, true, '무료 여부'); eq(dec.cost, 0, '무료 비용 0'); eq(dec.reason, 'free_queue', '사유 free_queue');
dec = Logic.canAskQuestion(0, 3);
eq(dec.ok, false, '티켓 0 · 대기 질문 3 → 차단'); eq(dec.reason, 'no_ticket', '사유 no_ticket'); eq(dec.cost, 1, '차단 시 필요 1장');
dec = Logic.canAskQuestion(2, 3);
eq(dec.ok, true, '티켓 2 · 대기 질문 3 → 허용'); eq(dec.free, false, '유료'); eq(dec.cost, 1, '1장 소모');
dec = Logic.canAskQuestion(5, 0);
eq(dec.ok, true, '대기 질문 0이면 티켓 있어도 무료'); eq(dec.cost, 0, '대기 0이면 항상 0장');

eq(Logic.applyAskTickets(2, 1), 1, '티켓 2 - 1 = 1');
eq(Logic.applyAskTickets(0, 1), 0, '티켓은 음수로 내려가지 않음');
eq(Logic.applyAskTickets(3, 0), 3, '무료 질문은 변화 없음');

let rw = Logic.applyAnswerReward(2);
eq(rw.tickets, 3, '답장 +1 → 3'); eq(rw.gained, 1, 'gained=1');
rw = Logic.applyAnswerReward(9); eq(rw.tickets, 10, '9 → 10'); eq(rw.gained, 1, '9→10 gained=1');
rw = Logic.applyAnswerReward(10); eq(rw.tickets, 10, '10 상한 유지'); eq(rw.gained, 0, '10에서 gained=0');

const msg = Logic.ticketBlockedMessage(3);
check(msg.indexOf('질문권이 다 떨어졌어요!') !== -1, '차단 문구 포함: 질문권이 다 떨어졌어요!');
check(msg.indexOf('대기 중인 질문 3개에 AI인 척 답장하면 +1 충전돼요.') !== -1, '차단 문구에 대기 질문 수 반영');
check(msg.indexOf('지금 답장하면 +1 바로 충전') !== -1, '차단 문구에 지금 답장하면 +1 바로 충전');
check(msg.indexOf('내일 0시에 2장 자동 충전돼요') !== -1, '차단 문구에 내일 0시에 2장 자동 충전돼요');

// ───────────────────────────── 10. 하루 2장 자동 충전 (KST)
section('10. 하루 2장 자동 충전 · KST 날짜 리셋');
eq(Logic.kstDateString(Date.UTC(2026, 11, 28, 14, 59, 59)), '2026-12-28', 'KST 23:59:59 → 2026-12-28');
eq(Logic.kstDateString(Date.UTC(2026, 11, 28, 15, 0, 0)), '2026-12-29', 'KST 00:00:00(UTC 15시) → 2026-12-29');
eq(Logic.kstDateString(Date.UTC(2026, 0, 1, 0, 0, 0)), '2026-01-01', 'KST 09:00 → 같은 날짜');
eq(Logic.kstDateString(Date.UTC(2025, 11, 31, 15, 0, 0)), '2026-01-01', '연도 경계 KST 자정 처리');

let rf = Logic.applyDailyRefill(0, '2026-12-27', '2026-12-28');
eq(rf.tickets, 2, '날짜 바뀜 · 0장 → 2장'); eq(rf.refilled, true, 'refilled=true'); eq(rf.rolled, true, 'rolled=true'); eq(rf.lastTicketRefillDate, '2026-12-28', '기준 날짜 갱신');
rf = Logic.applyDailyRefill(1, '2026-12-27', '2026-12-28');
eq(rf.tickets, 2, '날짜 바뀜 · 1장 → 2장'); eq(rf.refilled, true, '1→2 refilled=true');
rf = Logic.applyDailyRefill(5, '2026-12-27', '2026-12-28');
eq(rf.tickets, 5, '날짜 바뀜 · 5장 → 그대로 5장'); eq(rf.refilled, false, '5→5 refilled=false'); eq(rf.rolled, true, '날짜는 갱신 rolled=true');
rf = Logic.applyDailyRefill(2, '2026-12-27', '2026-12-28');
eq(rf.tickets, 2, '날짜 바뀜 · 2장 → 그대로 2장'); eq(rf.refilled, false, '2→2 refilled=false');
rf = Logic.applyDailyRefill(0, '2026-12-28', '2026-12-28');
eq(rf.tickets, 0, '같은 날 0장은 충전 안 됨'); eq(rf.rolled, false, '같은 날 rolled=false'); eq(rf.refilled, false, '같은 날 refilled=false');
rf = Logic.applyDailyRefill(15, '2026-12-27', '2026-12-28');
eq(rf.tickets, 10, '상한 10장 유지'); eq(rf.refilled, false, '10장 초과 유지');

// localStorage 기반 Shared.ensureDailyTickets 리셋 시나리오
section('10-b. Shared.ensureDailyTickets 날짜 롤오버 (localStorage)');
(function testSharedRefill() {
  // 테스트용 저장소 초기화
  const LS2 = Shared.storage();
  ['humanai:tickets', 'humanai:lastTicketRefillDate'].forEach(k => { try { LS2.removeItem(k); } catch (e) {} });
  const day1 = Date.UTC(2026, 11, 27, 3, 0, 0);  // KST 2026-12-27 12:00
  const day2 = Date.UTC(2026, 11, 28, 3, 0, 0);  // KST 2026-12-28 12:00
  let info = Shared.ensureDailyTickets(day1);
  eq(info.tickets, 2, '첫 방문 2장'); eq(info.rolled, false, '첫 방문 rolled=false');
  eq(Shared.getLastTicketRefillDate(), '2026-12-27', '첫 기준 날짜 2026-12-27');
  Shared.setTickets(0);
  info = Shared.ensureDailyTickets(day1);
  eq(info.tickets, 0, '같은 날 소진 후 0장 유지'); eq(info.refilled, false, '같은 날 no refill');
  info = Shared.ensureDailyTickets(day2);
  eq(info.tickets, 2, '다음 날 0 → 2장 자동 충전'); eq(info.refilled, true, '다음 날 refilled=true');
  eq(Shared.getLastTicketRefillDate(), '2026-12-28', '기준 날짜 2026-12-28 갱신');
  Shared.setTickets(5);
  info = Shared.ensureDailyTickets(Date.UTC(2026, 11, 29, 3, 0, 0));
  eq(info.tickets, 5, '다음 날 5장 → 5장 그대로'); eq(info.refilled, false, '5장은 refilled=false');
})();

// ───────────────────────────── 11. 시드 데이터
section('11. 시드 데이터');
const seeds = Logic.buildSeedQuestions(T0);
eq(seeds.length, 10, '시드 질문 10개 (명답 7 + 대기 3)');
eq(seeds.filter(q => q.status === 'answered' && q.reply).length, 7, '명답변 7개 (손그림 샘플 1개 포함)');
eq(seeds.filter(q => q.status === 'waiting').length, 3, '대기 질문 3개');
check(seeds.every(q => Logic.validateQuestion(q.text).ok), '시드 질문 모두 필터 통과');
check(seeds.filter(q => q.reply).every(q => Logic.validateReply(q.reply.text).ok), '시드 답장 모두 필터 통과');
check(seeds.filter(q => q.reply).every(q => q.reply.votes.fooled + q.reply.votes.human > 0), '시드 답장 모두 투표 수 있음');
check(seeds.every(q => q.createdAt < T0), '시드 질문은 과거 시각');
eq(Logic.sortFeed(seeds, 'latest').length, 7, '시드 피드 7개');
const seedDrawing = seeds.find(q => q.kind === 'drawing');
check(!!seedDrawing && seedDrawing.status === 'answered', '시드에 손그림 질문 1개 존재');
if (seedDrawing) {
  eq(!!seedDrawing.reply.drawingStrokes, true, '손그림 시드 답장에 strokes 있음');
  eq(Logic.validateDrawingStrokes(seedDrawing.reply.drawingStrokes).ok, true, '손그림 시드 strokes 검증 통과');
  check(Logic.charLength(seedDrawing.reply.drawingCaption) <= Logic.LIMITS.DRAWING_MAX_CAPTION, '손그림 시드 캡션 120자 이하');
  check(Logic.parseStrokes(seedDrawing.reply.drawingStrokes).length >= 5, '손그림 시드 획 5개 이상');
}
check(seeds.filter(q => q.kind === 'text').length === 9, '일반 시드 질문은 kind=text');

// ───────────────────────────── 12. 기타
section('12. 알바명 · 공유 · 설정 판별');
eq(Logic.generateAlias(() => 0), '알바 #100', 'generateAlias(0) = 알바 #100');
eq(Logic.generateAlias(() => 0.999), '알바 #999', 'generateAlias(0.999) = 알바 #999');
check(Logic.generateAlias().length <= Logic.LIMITS.MAX_ALIAS, '자동 알바명 12자 이하');
const share = Logic.buildShareText(seeds[0]);
check(share.indexOf('Q. ') === 0 && share.indexOf('A. ') > 0 && share.indexOf('휴먼AI') > 0, '공유 문구 형식');
eq(Logic.isFirebaseConfig({}), false, '빈 설정 → 체험 모드');
eq(Logic.isFirebaseConfig({ projectId: '', apiKey: 'x' }), false, 'projectId 비면 체험 모드');
eq(Logic.isFirebaseConfig({ projectId: 'p', apiKey: '' }), false, 'apiKey 비면 체험 모드');
eq(Logic.isFirebaseConfig({ projectId: 'human-ai', apiKey: 'AIza...' }), true, 'projectId+apiKey → 실시간 모드');
eq(Logic.PROMPT_CHIPS.length >= 6, true, '프롬프트 칩 6개 이상');
eq(Logic.AI_PHRASES.length, 7, 'AI 말투 퀵버튼 7개');
eq(Logic.REPORT_REASONS.join(','), '욕설/비하,개인정보 노출,음란/불쾌,도배/광고', '신고 사유 4종');
check(Logic.AI_PHRASES.indexOf('죄송합니다. 저는 언어 모델로서') !== -1, 'AI 말투: 죄송합니다. 저는 언어 모델로서');

// ───────────────────────────── 14. 🎁 친구 초대(추천) 보상
section('14. 친구 초대 링크 · 자기/중복 초대 거부 · 보상 계산 · 하루 5명 상한');
eq(Logic.buildInviteUrl('human-abc_1', { origin: 'https://pjs090616.github.io', pathname: '/human-ai/' }),
   'https://pjs090616.github.io/human-ai/?ref=human-abc_1', '초대 링크 형식 (?ref=인코딩)');
eq(Logic.buildInviteUrl('a b/c', { origin: 'https://x.test', pathname: '/' }), 'https://x.test/?ref=a%20b%2Fc', '초대 링크 URL 인코딩');
eq(Logic.parseRefFromSearch('?ref=abc123'), 'abc123', '?ref= 파싱');
eq(Logic.parseRefFromSearch('?foo=1&ref=human-x_y&bar=2'), 'human-x_y', '여러 쿼리 중 ref 파싱');
eq(Logic.parseRefFromSearch('?ref=a%20b'), 'a b', 'ref 디코딩');
eq(Logic.parseRefFromSearch(''), '', 'ref 없음');
eq(Logic.parseRefFromSearch('?other=1'), '', '다른 쿼리만 있으면 빈 문자열');
eq(Logic.isValidRefCode('human-ab_1-2'), true, '정상 초대 코드');
eq(Logic.isValidRefCode('ab'), false, '4자 미만 코드 거부');
eq(Logic.isValidRefCode('ab cd'), false, '공백 포함 코드 거부');
eq(Logic.isValidRefCode('x'.repeat(81)), false, '81자 초과 코드 거부');

eq(Logic.evaluateReferral({ ref: 'human-friend1', myId: 'human-me1' }).ok, true, '정상 초대 → ok');
eq(Logic.evaluateReferral({ ref: 'human-me1', myId: 'human-me1' }).code, 'self', '자기 초대 거부(self)');
eq(Logic.evaluateReferral({ ref: 'human-friend1', myId: 'human-me1', alreadyRedeemed: true }).code, 'already', '이미 받은 브라우저 재초대 거부(already)');
eq(Logic.evaluateReferral({ ref: '', myId: 'human-me1' }).code, 'empty', '빈 ref 거부');
eq(Logic.evaluateReferral({ ref: 'a', myId: 'human-me1' }).code, 'invalid', '형식 오류 ref 거부');
eq(Logic.evaluateReferral({ ref: 'human-me1', myId: 'human-me1', alreadyRedeemed: true }).code, 'self', '자기 초대는 already 보다 먼저 거부');
eq(Logic.evaluateReferral(null).ok, false, 'opts 없음 안전');

let ib = Logic.applyInviteeBonus(2);
eq(ib.tickets, 3, '친구 +1: 2 → 3'); eq(ib.gained, 1, '친구 gained=1');
ib = Logic.applyInviteeBonus(9); eq(ib.tickets, 10, '친구 +1: 9 → 10');
ib = Logic.applyInviteeBonus(10); eq(ib.tickets, 10, '친구 +1: 최대 10장 유지'); eq(ib.gained, 0, '최대일 때 gained=0');
ib = Logic.applyInviteeBonus(0); eq(ib.tickets, 1, '친구 +1: 0 → 1');

eq(Logic.referralDailyRemaining(0), 5, '하루 남은 초대 5명');
eq(Logic.referralDailyRemaining(3), 2, '3명 처리 후 2명 남음');
eq(Logic.referralDailyRemaining(5), 0, '5명 처리 후 0명');
eq(Logic.referralDailyRemaining(9), 0, '음수 없음');

let rr = Logic.applyReferralRewards(2, 1, 0);
eq(rr.claimedCount, 1, '초대 1명 처리'); eq(rr.gained, 2, '초대 1명 → +2장'); eq(rr.tickets, 4, '2 → 4'); eq(rr.dailyUsed, 1, '오늘 1명 처리'); eq(rr.skippedByDailyCap, 0, '상한 스킵 없음');
rr = Logic.applyReferralRewards(9, 1, 0);
eq(rr.tickets, 10, '9장에서 +2 → 10장 상한'); eq(rr.gained, 1, 'gained=1'); eq(rr.claimedCount, 1, '처리 1명');
rr = Logic.applyReferralRewards(10, 1, 0);
eq(rr.tickets, 10, '10장에서도 유지'); eq(rr.gained, 0, 'gained=0'); eq(rr.claimedCount, 1, '이미 최대여도 처리 1명');
rr = Logic.applyReferralRewards(2, 6, 0);
eq(rr.claimedCount, 5, '하루 최대 5명만 처리'); eq(rr.skippedByDailyCap, 1, '6명 중 1명 스킵'); eq(rr.tickets, 10, '5명×2장 상한 10'); eq(rr.dailyUsed, 5, '오늘 5명');
rr = Logic.applyReferralRewards(0, 2, 4);
eq(rr.claimedCount, 1, '오늘 4명 처리 후 1명만 가능'); eq(rr.gained, 2, '+2장'); eq(rr.tickets, 2, '0 → 2'); eq(rr.dailyUsed, 5, '오늘 5명'); eq(rr.skippedByDailyCap, 1, '1명 스킵');
rr = Logic.applyReferralRewards(0, 3, 5);
eq(rr.claimedCount, 0, '하루 상한 도달 → 0명'); eq(rr.gained, 0, '보상 0'); eq(rr.skippedByDailyCap, 3, '3명 스킵');
rr = Logic.applyReferralRewards(8, 5, 0);
eq(rr.claimedCount, 5, '5명 처리'); eq(rr.tickets, 10, '8장 → 10장 상한'); eq(rr.gained, 2, 'gained=2');
eq(Logic.INVITE_RULE_TEXT, '친구 1명 초대하면 나 +2장 · 친구 +1장! (하루 최대 5명, 총 최대 10장)', '친구 초대 규칙 문구 일치');
eq(Logic.REFERRAL.INVITER_BONUS, 2, '초대자 보너스 +2'); eq(Logic.REFERRAL.INVITEE_BONUS, 1, '초대받은 사람 +1'); eq(Logic.REFERRAL.DAILY_MAX_INVITES, 5, '하루 최대 5명');

// ───────────────────────────── 15. 👤 계정 · 식별코드 HA-XXXX-XXXX
section('15. 계정 로그인 · SHA-256 · 식별코드(HA-XXXX-XXXX) · 비밀번호 찾기');
eq(Logic.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'SHA-256("abc") 일치');
eq(Logic.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'SHA-256("") 일치');
eq(Logic.sha256Hex('한글'), Logic.sha256Hex('한글'), '유니코드 해시 안정적');
check(Logic.sha256Hex('human-ai').length === 64, 'SHA-256 64자 hex');

const code1 = Logic.userCodeFromUid('firebase-uid-123');
check(/^HA-[0-9A-F]{4}-[0-9A-F]{4}$/.test(code1), '식별코드 형식 HA-XXXX-XXXX', code1);
eq(Logic.userCodeFromUid('firebase-uid-123'), code1, '같은 uid → 같은 식별코드(결정적)');
check(Logic.userCodeFromUid('firebase-uid-456') !== code1, '다른 uid → 다른 식별코드');
eq(Logic.userCodeFromUid(''), '', '빈 uid → 빈 문자열');
eq(Logic.userCodeFromUid('  firebase-uid-123  '), code1, 'uid 앞뒤 공백 무시');
eq(Logic.userCodeFromUid('firebase-uid-123'),
   'HA-' + Logic.sha256Hex('human-ai-uid-v1:firebase-uid-123').toUpperCase().slice(0, 4) + '-' + Logic.sha256Hex('human-ai-uid-v1:firebase-uid-123').toUpperCase().slice(4, 8),
   '식별코드 = SHA-256("human-ai-uid-v1:" + uid) 앞 8자');
eq(Logic.USER_CODE_INDEX_COLLECTION, 'userCodeIndex', 'userCodeIndex 컬렉션명');

eq(Logic.isUserCode('HA-1A2B-3C4D'), true, 'isUserCode 대문자'); eq(Logic.isUserCode('ha-1a2b-3c4d'), true, 'isUserCode 소문자'); eq(Logic.isUserCode('SR-1A2B-3C4D'), false, '다른 접두사 거부');
eq(Logic.normalizeUserCode(' ha-1a2b-3c4d '), 'HA-1A2B-3C4D', 'normalizeUserCode 대문자 정리');
eq(Logic.normalizeUserCode('bad'), '', '형식 아님 → 빈 문자열');

const codeHash = Logic.userCodeResetHash('ha-1a2b-3c4d');
eq(codeHash.length, 64, 'userCodeResetHash 64자 hex');
eq(codeHash, Logic.userCodeResetHash('HA-1A2B-3C4D'), '대소문자 무관 같은 해시');
eq(codeHash, Logic.sha256Hex('human-ai-code-reset-v1:HA-1A2B-3C4D'), '코드 해시 = SHA-256("human-ai-code-reset-v1:" + 대문자 코드)');
eq(Logic.userCodeResetHash('bad'), '', '형식 아님 → 빈 해시');

let pi = Logic.parseLoginIdentifier('  Someone@Example.COM ');
eq(pi.kind, 'email', '로그인 입력 @ 포함 → 이메일'); eq(pi.value, 'someone@example.com', '이메일 소문자 정규화');
pi = Logic.parseLoginIdentifier(' MyID_01 ');
eq(pi.kind, 'username', '로그인 입력 @ 없음 → 아이디'); eq(pi.value, 'myid_01', '아이디 소문자 정규화');

let pr = Logic.parseResetIdentifier('name@example.com'); eq(pr.kind, 'email', '재설정 입력 이메일');
pr = Logic.parseResetIdentifier('ha-1a2b-3c4d'); eq(pr.kind, 'code', '재설정 입력 식별코드'); eq(pr.value, 'HA-1A2B-3C4D', '식별코드 대문자 정규화');
eq(Logic.parseResetIdentifier('whoami').kind, 'invalid', '재설정 입력 형식 오류');
eq(Logic.parseResetIdentifier('').kind, 'empty', '재설정 입력 빈 값');

eq(Logic.isValidUsername('abc_01'), true, '아이디 3자 이상 허용'); eq(Logic.isValidUsername('ab'), false, '아이디 2자 거부');
eq(Logic.isValidUsername('a'.repeat(20)), true, '아이디 20자 허용'); eq(Logic.isValidUsername('a'.repeat(21)), false, '아이디 21자 거부');
eq(Logic.isValidUsername('bad name'), false, '아이디 공백 거부');
eq(Logic.isValidEmail('name@example.com'), true, '정상 이메일'); eq(Logic.isValidEmail('bad@'), false, '잘못된 이메일'); eq(Logic.isValidEmail('no-at.com'), false, '골뱅이 없는 이메일');
eq(Logic.isValidPassword('123456'), true, '비밀번호 6자 허용'); eq(Logic.isValidPassword('12345'), false, '비밀번호 5자 거부');

let vs = Logic.validateSignup({ alias: '알바 #402', username: 'MyID', email: ' A@B.COM ', password: 'secret1' });
eq(vs.ok, true, '회원가입 입력 정상'); eq(vs.values.username, 'myid', '아이디 정규화'); eq(vs.values.email, 'a@b.com', '이메일 정규화'); eq(vs.values.alias, '알바 #402', '닉네임 유지');
vs = Logic.validateSignup({ alias: '알바 #402', username: '', email: 'a@b.com', password: 'secret1' });
eq(vs.ok, true, '아이디는 선택 입력(비워도 가입 가능)');
vs = Logic.validateSignup({ alias: '', username: 'myid', email: 'a@b.com', password: 'secret1' });
eq(vs.ok, false, '닉네임 없으면 거부'); eq(vs.code, 'alias', '닉네임 오류 코드'); eq(vs.errors.alias, '질문을 입력해 주세요.' === vs.errors.alias ? 'x' : vs.errors.alias, 'alias 오류 메시지 존재');
check(!!vs.errors.alias, '닉네임 오류 메시지 존재');
vs = Logic.validateSignup({ alias: '알바 #402', username: 'ab', email: 'a@b.com', password: 'secret1' });
eq(vs.ok, false, '짧은 아이디 거부'); eq(vs.code, 'username', '아이디 오류 코드');
vs = Logic.validateSignup({ alias: '알바 #402', username: 'myid', email: 'nope', password: 'secret1' });
eq(vs.ok, false, '잘못된 이메일 거부'); eq(vs.code, 'email', '이메일 오류 코드');
vs = Logic.validateSignup({ alias: '알바 #402', username: 'myid', email: 'a@b.com', password: '123' });
eq(vs.ok, false, '짧은 비밀번호 거부'); eq(vs.code, 'password', '비밀번호 오류 코드');
check(Logic.authErrorMessage('auth/operation-not-allowed').indexOf('이메일/비밀번호') !== -1, 'auth/operation-not-allowed 한국어 안내');
check(Logic.authErrorMessage('auth/invalid-credential').indexOf('비밀번호가 맞지 않아요') !== -1, 'auth/invalid-credential 한국어 안내');
check(Logic.authErrorMessage('auth/unauthorized-domain').length > 0, 'auth/unauthorized-domain 안내 존재');

section('15-b. LocalAuth(체험 모드 간이 계정) 가입 · 로그인 · 로그아웃 · 비밀번호 찾기 · 슬롯 분리');
(async function localAuthFlow() {
  const LS3 = Shared.storage();
  Object.values(Shared.KEYS).forEach(k => { try { LS3.removeItem(k); } catch (e) {} });
  Shared.setAuthUid(null);
  const LocalAuth = StoreModule.LocalAuth;
  eq(LocalAuth.currentUser(), null, '로그아웃 상태 currentUser null');

  let res = await LocalAuth.signUp({ alias: '호시노알바', username: 'ichika_fan', email: 'fan@example.com', password: 'secret1', keepLoggedIn: true });
  eq(res.ok, true, 'LocalAuth 회원가입 성공');
  const uid = res.user.uid;
  check(uid.indexOf('local-') === 0, '로컬 uid 형식');
  eq(res.user.alias, '호시노알바', '닉네임 저장');
  eq(res.user.userCode, Logic.userCodeFromUid(uid), '식별코드 = uid 기반 HA-XXXX-XXXX');
  check(/^HA-[0-9A-F]{4}-[0-9A-F]{4}$/.test(res.user.userCode), '식별코드 형식');
  eq(LocalAuth.currentUser().uid, uid, '가입 직후 로그인 상태');
  eq(res.user.email, 'fan@example.com', '이메일 저장');
  eq(res.user.username, 'ichika_fan', '아이디 저장');

  // 계정 슬롯 분리: 로그인 중 티켓은 uid 전용 슬롯
  Shared.setTickets(5);
  eq(LS3.getItem('humanai:tickets:' + uid), '5', '로그인 계정 티켓은 uid 전용 슬롯에 저장');
  eq(LS3.getItem('humanai:tickets'), null, '익명 슬롯 티켓은 건드리지 않음');

  // 중복 가입 거부
  res = await LocalAuth.signUp({ alias: '다른알바', username: 'other_id', email: 'fan@example.com', password: 'secret1' });
  eq(res.ok, false, '같은 이메일 재가입 거부'); eq(res.code, 'auth/email-already-in-use', '중복 이메일 코드');
  res = await LocalAuth.signUp({ alias: '다른알바', username: 'ichika_fan', email: 'other@example.com', password: 'secret1' });
  eq(res.ok, false, '같은 아이디 재가입 거부'); eq(res.code, 'username-taken', '중복 아이디 코드');
  res = await LocalAuth.signUp({ alias: '다른알바', username: 'x', email: 'other@example.com', password: 'secret1' });
  eq(res.ok, false, '입력 검증 실패 거부'); eq(res.code, 'invalid-input', 'invalid-input 코드');

  // 로그아웃 → 익명 슬롯으로 복귀
  await LocalAuth.signOut();
  eq(LocalAuth.currentUser(), null, '로그아웃 후 currentUser null');
  eq(Shared.getTickets(), 2, '로그아웃하면 익명 슬롯(초기 2장)으로 복귀');
  Shared.setAuthUid(uid, true);
  eq(Shared.getTickets(), 5, '다시 로그인하면 그 계정의 5장 슬롯');
  await LocalAuth.signOut();

  // 로그인: 이메일 / 아이디 / 오류
  res = await LocalAuth.signIn('fan@example.com', 'wrongpw', true);
  eq(res.ok, false, '틀린 비밀번호 로그인 거부'); eq(res.code, 'auth/invalid-credential', '코드 invalid-credential');
  res = await LocalAuth.signIn('noone@example.com', 'secret1', true);
  eq(res.ok, false, '없는 이메일 로그인 거부');
  res = await LocalAuth.signIn('ichika_fan', 'secret1', true);
  eq(res.ok, true, '아이디로 로그인 성공'); eq(res.user.uid, uid, '같은 계정 uid');
  eq(Shared.getTickets(), 5, '로그인 후 계정 티켓 5장 유지');
  await LocalAuth.signOut();
  res = await LocalAuth.signIn(' FAN@Example.com ', 'secret1', false);
  eq(res.ok, true, '이메일(대소문자/공백)로 로그인 성공');
  await LocalAuth.signOut();

  // 비밀번호 찾기: 이메일 / 식별코드
  res = await LocalAuth.resetPassword('fan@example.com');
  eq(res.ok, true, '이메일 비밀번호 찾기 요청 처리'); eq(res.sent, true, '가입 이메일 발견'); eq(res.via, 'email', '경로 email');
  res = await LocalAuth.resetPassword('HA-0000-0000');
  eq(res.ok, true, '미등록 식별코드도 오류 없이 처리'); eq(res.sent, false, '미등록 식별코드는 sent=false');
  res = await LocalAuth.resetPassword(res && code1 ? code1 : code1);
  // 위는 다른 코드 — 실제 계정의 코드로 다시
  res = await LocalAuth.resetPassword(Logic.userCodeFromUid(uid));
  eq(res.ok, true, '식별코드 비밀번호 찾기 처리'); eq(res.sent, true, '식별코드로 계정 찾음'); eq(res.via, 'code', '경로 code');
  check(res.message.indexOf('fan@example.com') === -1, '식별코드 경로 응답에 이메일 미노출');
  res = await LocalAuth.resetPassword('not-an-email-or-code');
  eq(res.ok, false, '형식 오류 식별자 거부'); eq(res.code, 'invalid-identifier', 'invalid-identifier 코드');
  res = await LocalAuth.resetPassword('');
  eq(res.ok, false, '빈 비밀번호 찾기 입력 거부');

  // 정리
  Object.values(Shared.KEYS).forEach(k => { try { LS3.removeItem(k); } catch (e) {} });
  Shared.setAuthUid(null);
})();

// ───────────────────────────── 16. 🛡️ 관리자 (이메일 · 2차 비밀번호 해시 · 공지/점검 · 신고 · 보너스)
section('16. 🛡️ 관리자 — 계정 판별 · 2차 비밀번호 솔트+SHA-256 · 공지/점검 · 신고 미리보기 · 질문권 보너스');
eq(Logic.ADMIN_EMAIL, 'phjnsa0412@gmail.com', '관리자 이메일 상수');
eq(Logic.isAdminEmail('phjnsa0412@gmail.com'), true, '관리자 이메일 일치');
eq(Logic.isAdminEmail('  PHJNSA0412@Gmail.com '), true, '관리자 이메일 대소문자/공백 무시');
eq(Logic.isAdminEmail('pjs.852412@gmail.com'), false, '일반 이메일은 관리자 아님');
eq(Logic.isAdminEmail(''), false, '빈 이메일은 관리자 아님');
eq(Logic.isAdminEmail(null), false, 'null 이메일은 관리자 아님');
eq(Logic.isAdminUser({ uid: 'u1', email: 'phjnsa0412@gmail.com' }), true, '관리자 계정(uid+이메일)');
eq(Logic.isAdminUser({ uid: '', email: 'phjnsa0412@gmail.com' }), false, 'uid 없으면 관리자 아님');
eq(Logic.isAdminUser({ uid: 'u1', email: 'other@example.com' }), false, '일반 계정은 관리자 아님');
eq(Logic.isAdminUser(null), false, 'null 사용자는 관리자 아님');

// 2차 비밀번호 — 솔트 + SHA-256 해시만 저장 · 평문 금지
let adminSalt = Logic.generateAdminSalt();
eq(adminSalt.length, 32, '솔트 32자 hex'); check(/^[0-9a-f]{32}$/.test(adminSalt), '솔트 hex 형식');
check(Logic.generateAdminSalt() !== Logic.generateAdminSalt(), '솔트는 매번 다른 랜덤값');
let saltFixed = '0123456789abcdef0123456789abcdef';
eq(Logic.adminPassDigest('2468', saltFixed), Logic.sha256Hex('human-ai-admin-v1:' + saltFixed + ':2468'), '다이제스트 = SHA-256(도메인 솔트 + salt + 비밀번호)');
check(Logic.adminPassDigest('2468', saltFixed) !== Logic.adminPassDigest('2468', 'ffffffffffffffffffffffffffffffff'), '같은 비밀번호도 솔트가 다르면 다른 해시');
check(/^[0-9a-f]{64}$/.test(Logic.adminPassDigest('2468', saltFixed)), '다이제스트 64자 hex');
check(Logic.adminPassDigest('2468', saltFixed) !== Logic.adminPassDigest('2469', saltFixed), '비밀번호가 다르면 다른 해시');
let cfgA = Logic.buildAdminConfig('2468', saltFixed, 1700000000000, 'phjnsa0412@gmail.com');
eq(cfgA.salt, saltFixed, 'buildAdminConfig salt');
eq(cfgA.passHash, Logic.adminPassDigest('2468', saltFixed), 'buildAdminConfig passHash');
check(!('password' in cfgA) && JSON.stringify(cfgA).indexOf('"2468"') === -1, '설정 문서에 평문 비밀번호 없음');
eq(Logic.verifyAdminPassword('2468', cfgA), true, '올바른 2차 비밀번호 통과');
eq(Logic.verifyAdminPassword('2469', cfgA), false, '틀린 2차 비밀번호 거부');
eq(Logic.verifyAdminPassword('', cfgA), false, '빈 2차 비밀번호 거부');
eq(Logic.verifyAdminPassword('2468', null), false, '설정 없으면 거부');
let normCfg = Logic.normalizeAdminConfig(cfgA);
eq(normCfg.configured, true, 'normalizeAdminConfig configured'); eq(normCfg.passHash, cfgA.passHash, 'normalizeAdminConfig passHash 유지');
eq(Logic.normalizeAdminConfig(null).configured, false, '설정 문서 없으면 configured=false');
eq(Logic.normalizeAdminConfig({ salt: 'x', passHash: 'short' }).configured, false, '잘못된 해시는 configured=false');
eq(Logic.validateAdminPassword('').ok, false, '빈 2차 비밀번호 설정 거부');
eq(Logic.validateAdminPassword('123').ok, false, '4자 미만 2차 비밀번호 거부');
eq(Logic.validateAdminPassword('1234').ok, true, '4자 이상 2차 비밀번호 허용');
eq(Logic.validateAdminPassword('x'.repeat(65)).ok, false, '64자 초과 거부');

// 공지 배너 · 점검 모드 (siteConfig/status)
const stDef = Logic.defaultSiteStatus();
eq(stDef.maintenance, false, '기본 점검 모드 OFF'); eq(stDef.noticeEnabled, false, '기본 공지 OFF'); eq(stDef.maintenanceMessage, '점검 중입니다', '기본 점검 문구');
eq(Logic.normalizeSiteStatus(null).maintenance, false, 'status 없음 → maintenance:false 안전 폴백');
eq(Logic.normalizeSiteStatus({ maintenance: 'yes' }).maintenance, false, 'maintenance 는 true 일 때만 켜짐');
let builtSt = Logic.buildSiteStatus({ notice: '  이번 주말 점검 예정!  ', noticeEnabled: true, maintenance: false, maintenanceMessage: '' }, 1234);
eq(builtSt.ok, true, '공지 저장 검증 통과'); eq(builtSt.status.notice, '이번 주말 점검 예정!', '공지 문구 trim'); eq(builtSt.status.noticeEnabled, true, '공지 ON'); eq(builtSt.status.maintenanceMessage, '점검 중입니다', '빈 점검 문구는 기본값');
eq(Logic.noticeBannerText(builtSt.status), '이번 주말 점검 예정!', '공지 ON → 배너 문구');
eq(Logic.noticeBannerText({ notice: '내용', noticeEnabled: false }), '', '공지 OFF → 배너 없음');
eq(Logic.noticeBannerText({ notice: '   ', noticeEnabled: true }), '', '공지 문구 비어 있으면 배너 없음');
builtSt = Logic.buildSiteStatus({ notice: '', noticeEnabled: true, maintenance: true, maintenanceMessage: '잠시 쉬어가요' }, 1234);
eq(builtSt.status.noticeEnabled, false, '문구 없는 공지 ON 은 자동 OFF');
eq(builtSt.status.maintenance, true, '점검 모드 ON'); eq(builtSt.status.maintenanceMessage, '잠시 쉬어가요', '점검 문구 저장');
eq(Logic.buildSiteStatus({ notice: '가'.repeat(201), noticeEnabled: true }).ok, false, '공지 200자 초과 거부');
eq(Logic.buildSiteStatus({ maintenanceMessage: '가'.repeat(301) }).ok, false, '점검 문구 300자 초과 거부');
eq(Logic.maintenanceOverlayVisible({ maintenance: true }, false), true, '점검 ON · 방문자 → 오버레이 표시');
eq(Logic.maintenanceOverlayVisible({ maintenance: true }, true), false, '점검 ON · 관리자 → 오버레이 숨김');
eq(Logic.maintenanceOverlayVisible({ maintenance: false }, false), false, '점검 OFF → 오버레이 없음');
eq(Logic.maintenanceMessageText({ maintenanceMessage: '' }), '점검 중입니다', '점검 문구 기본값 노출');

// 신고 목록 · 미리보기
const qsAdmin = [
  { id: 'q1', text: '질문 하나', status: 'answered', reply: { text: '답장 하나' } },
  { id: 'q2', text: '대기 질문', status: 'waiting', reply: null }
];
eq(Logic.reportPreviewText({ targetType: 'question', targetId: 'q1' }, qsAdmin).text, 'Q. 질문 하나', '질문 신고 미리보기');
eq(Logic.reportPreviewText({ targetType: 'reply', targetId: 'q1' }, qsAdmin).text, 'A. 답장 하나', '답장 신고 미리보기');
eq(Logic.reportPreviewText({ targetType: 'question', targetId: 'gone' }, qsAdmin).found, false, '없는 글 신고 found=false');
check(Logic.reportPreviewText({ targetType: 'question', targetId: 'gone' }, qsAdmin).text.indexOf('삭제') !== -1, '없는 글 신고 안내 문구');
eq(Logic.reportPreviewText({ targetType: 'reply', targetId: 'q2' }, qsAdmin).found, true, '답장 없는 질문도 found=true');
let sortedReports = Logic.sortReports([{ id: 'a', createdAt: 100 }, { id: 'b', createdAt: 300 }, { id: 'c', createdAt: 200 }]);
eq(sortedReports.map(r => r.id).join(','), 'b,c,a', '신고 최신순 정렬');
eq(Logic.sortReports(null).length, 0, '신고 null → 빈 목록');

// 질문권 보너스 (bonusTickets · bonusNonce)
const bg1 = Logic.buildBonusGrant(0, 2, 'n1', 1000);
eq(bg1.bonusTickets, 2, '+2 지급'); eq(bg1.bonusNonce, 'n1', 'nonce 저장'); eq(bg1.bonusUpdatedAt, 1000, 'bonusUpdatedAt');
const bg2 = Logic.buildBonusGrant(2, 5, 'n2', 2000);
eq(bg2.bonusTickets, 7, '+5 누적 지급');
eq(Logic.buildBonusReset('n3', 3000).bonusTickets, 0, '초기화 bonusTickets 0');
eq(Logic.buildBonusReset('n3', 3000).bonusNonce, 'n3', '초기화 새 nonce');
let bsAdmin = Logic.computeBonusSync(null, { bonusTickets: 2, bonusNonce: 'n1' }, 2);
eq(bsAdmin.changed, true, '첫 보너스 반영'); eq(bsAdmin.tickets, 4, '질문권 2 + 2 = 4'); eq(bsAdmin.reason, 'granted', 'reason granted');
bsAdmin = Logic.computeBonusSync({ nonce: 'n1', amount: 2 }, { bonusTickets: 2, bonusNonce: 'n1' }, 4);
eq(bsAdmin.changed, false, '같은 nonce 재반영 없음(중복 지급 방지)'); eq(bsAdmin.tickets, 4, '티켓 유지'); eq(bsAdmin.reason, 'already_applied', 'reason already_applied');
bsAdmin = Logic.computeBonusSync({ nonce: 'n1', amount: 2 }, { bonusTickets: 7, bonusNonce: 'n2' }, 4);
eq(bsAdmin.changed, true, '추가 지급 반영'); eq(bsAdmin.tickets, 9, '4 + 차액 5 = 9'); eq(bsAdmin.applied.amount, 7, '누적 보너스 7 기록');
bsAdmin = Logic.computeBonusSync({ nonce: 'n2', amount: 7 }, { bonusTickets: 12, bonusNonce: 'n3' }, 9);
eq(bsAdmin.tickets, 10, '질문권 최대 10장 상한 유지'); eq(bsAdmin.applied.amount, 12, '보너스 누적값 기록');
bsAdmin = Logic.computeBonusSync({ nonce: 'n2', amount: 7 }, { bonusTickets: 0, bonusNonce: 'n4' }, 8);
eq(bsAdmin.changed, true, '초기화 반영'); eq(bsAdmin.tickets, 2, '초기화 → 기본 2장'); eq(bsAdmin.reason, 'reset', 'reason reset'); eq(bsAdmin.applied.amount, 0, '적용 보너스 0');
bsAdmin = Logic.computeBonusSync({ nonce: 'n4', amount: 0 }, { bonusTickets: 0, bonusNonce: 'n4' }, 2);
eq(bsAdmin.changed, false, '초기화 후 같은 nonce 재적용 없음');
bsAdmin = Logic.computeBonusSync(null, null, 3);
eq(bsAdmin.changed, false, '보너스 문서 없으면 변화 없음'); eq(bsAdmin.tickets, 3, '티켓 유지'); eq(bsAdmin.reason, 'none', 'reason none');
bsAdmin = Logic.computeBonusSync(null, { bonusTickets: 5, bonusNonce: '' }, 3);
eq(bsAdmin.changed, false, 'nonce 없는 문서 무시');

// ───────────────────────────── 17. 🎨 손그림 페이로드 · 획 압축 · 검증 (v1.1)
section('17. 🎨 손그림 모드 — 12색·3굵기 · 획 압축(≤120획/1,500점) · 이미지/캡션 검증');
eq(Logic.DRAWING_COLORS.length, 12, '손그림 색상 12가지');
check(Logic.DRAWING_COLORS.every(c => /^#[0-9a-f]{6}$/i.test(c)), '색상 모두 hex');
eq(new Set(Logic.DRAWING_COLORS).size, 12, '색상 12가지 모두 다름');
eq(Logic.DRAWING_BRUSH_SIZES.length, 3, '브러시 굵기 3단계');
eq(Logic.DRAWING_CANVAS.width + 'x' + Logic.DRAWING_CANVAS.height, '400x300', '캔버스 논리 크기 4:3');
eq(Logic.LIMITS.DRAWING_MAX_IMAGE_CHARS, 180000, '이미지 최대 180,000자');
eq(Logic.LIMITS.DRAWING_MAX_STROKE_CHARS, 120000, '획 JSON 최대 120,000자');
eq(Logic.LIMITS.DRAWING_MAX_STROKES, 120, '최대 120획');
eq(Logic.LIMITS.DRAWING_MAX_POINTS, 1500, '최대 1,500점');
eq(Logic.LIMITS.DRAWING_MAX_CAPTION, 120, '그림 캡션 최대 120자');

// parseStrokes: 저장 형식(c/s/p/e) · 편집 형식(color/size/points/eraser) 모두 이해
let ps = Logic.parseStrokes([{ c: '#ef4444', s: 6, p: [[10, 20], [30, 40]] }, { c: '#111827', s: 4, e: 1, p: [[5, 5]] }]);
eq(ps.length, 2, 'parseStrokes 컴팩트 형식 2획'); eq(ps[0].color, '#ef4444', '컴팩트 c → color'); eq(ps[1].eraser, true, '컴팩트 e → eraser'); eq(ps[1].color, '#ffffff', '지우개 획은 흰색');
ps = Logic.parseStrokes([{ color: '#0ea5e9', size: 12, points: [[1, 1], [2, 2]] }]);
eq(ps[0].size, 12, '편집 형식 size 유지'); eq(ps[0].points.length, 2, '편집 형식 points 유지');
eq(Logic.parseStrokes('not json').length, 0, '잘못된 JSON → 빈 배열'); eq(Logic.parseStrokes(null).length, 0, 'null → 빈 배열');
eq(Logic.parseStrokes([{ p: [[9999, -50]] }])[0].points[0].join(','), '400,0', '좌표 0..400/0..300 으로 클램프');

// compactStrokes: 120획 / 1,500점 상한으로 압축
const manyStrokes = [];
for (let i = 0; i < 150; i++) { const pts = []; for (let j = 0; j < 40; j++) pts.push([i, j * 5]); manyStrokes.push({ color: '#3b82f6', size: 6, points: pts }); }
const compacted = Logic.compactStrokes(manyStrokes);
eq(compacted.length, 120, '150획 → 120획으로 압축');
check(Logic.countStrokePoints(compacted) <= 1500, '6,000점 → 1,500점 이하로 압축', Logic.countStrokePoints(compacted));
check(compacted[0].p[0].join(',') === '0,0' && compacted[119].p[0][0] === 149, '압축 시 첫 획·마지막 획 유지');
const jsonC = JSON.stringify(compacted);
check(jsonC.length <= Logic.LIMITS.DRAWING_MAX_STROKE_CHARS, '압축 JSON 120,000자 이하', jsonC.length);
eq(Logic.parseStrokes(jsonC).length, 120, '압축 JSON 복원 시 120획');
eq(Logic.compactStrokes([]).length, 0, '빈 획 → 빈 배열');
eq(Logic.compactStrokes([{ p: [[1, 1], [2, 2], [3, 3], [4, 4]] }], { maxStrokes: 1, maxPoints: 2 })[0].p.length, 2, 'maxPoints 지정 시 그 이하로 샘플링');
const sampled = Logic.compactStrokes([{ p: [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]] }], { maxPoints: 3 })[0].p;
eq(sampled.length, 3, '5점 → 3점 샘플'); eq(sampled[0].join(','), '0,0', '첫 점 유지'); eq(sampled[2].join(','), '4,4', '마지막 점 유지');

// validateDrawingStrokes: 상한 초과 거부 · 정상 통과
let vsd = Logic.validateDrawingStrokes([{ color: '#111827', size: 6, points: [[10, 10], [20, 20]] }]);
eq(vsd.ok, true, '정상 획 검증 통과'); eq(vsd.strokeCount, 1, 'strokeCount 1'); eq(vsd.pointCount, 2, 'pointCount 2');
check(vsd.json.indexOf('"c"') !== -1 && vsd.json.indexOf('"p"') !== -1, '저장 JSON 은 콤팩트 키(c/s/p)');
eq(Logic.validateDrawingStrokes([]).code, 'no_strokes', '빈 획 → no_strokes');
const overStrokes = []; for (let i = 0; i < 121; i++) overStrokes.push({ p: [[1, 1]] });
eq(Logic.validateDrawingStrokes(overStrokes).code, 'too_many_strokes', '121획 → too_many_strokes');
const exactStrokes = []; for (let i = 0; i < 120; i++) { const pts = []; for (let j = 0; j < 12; j++) pts.push([i, j]); exactStrokes.push({ p: pts }); }
eq(Logic.validateDrawingStrokes(exactStrokes).ok, true, '120획·1,440점 허용');
const overPts = [{ p: [] }]; for (let j = 0; j <= 1500; j++) overPts[0].p.push([j % 400, j % 300]);
eq(Logic.validateDrawingStrokes(overPts).code, 'too_many_points', '1,501점 → too_many_points');
eq(Logic.validateDrawingStrokes('[' .repeat(120001)).code, 'strokes_too_large', '120,000자 초과 JSON 문자열 → strokes_too_large');

// 캡션 검증
const equalCap = Logic.validateDrawingCaption('');
eq(equalCap.ok, true, '빈 캡션 허용(선택 입력)');
eq(Logic.validateDrawingCaption('가'.repeat(120)).ok, true, '캡션 120자 허용');
eq(Logic.validateDrawingCaption('가'.repeat(121)).code, 'caption_too_long', '캡션 121자 거부');
eq(Logic.validateDrawingCaption('이 시발 그림').code, 'profanity', '캡션 욕설 거부');
eq(Logic.validateDrawingCaption('010-1234-5678').code, 'pii', '캡션 전화번호 거부');
eq(Logic.validateDrawingCaption('  귀엽게 그렸어요  ').value, '귀엽게 그렸어요', '캡션 trim');
eq(Logic.buildDrawingReplyText(''), '손으로 그린 그림으로 답했어요 🎨', '빈 캡션 기본 문구');
eq(Logic.buildDrawingReplyText('이치카 냥이 🐱'), '이치카 냥이 🐱', '캡션 있으면 그대로 사용');

// 이미지 data URL 검증
const tinyPng = 'data:image/png;base64,' + 'A'.repeat(120);
eq(Logic.isValidDrawingImage(tinyPng), true, 'data:image/png;base64 정상');
eq(Logic.isValidDrawingImage('data:image/webp;base64,abc+/='), true, 'data:image/webp 정상');
eq(Logic.isValidDrawingImage('data:image/jpeg;base64,abc123'), true, 'data:image/jpeg 정상');
eq(Logic.isValidDrawingImage('https://example.com/a.png'), false, '외부 URL 거부');
eq(Logic.isValidDrawingImage('data:image/svg+xml;base64,PHN2Zz4='), false, 'SVG data URL 거부');
eq(Logic.isValidDrawingImage('data:text/html;base64,AAAA'), false, 'HTML data URL 거부');
eq(Logic.isValidDrawingImage(''), false, '빈 이미지 거부');
eq(Logic.isValidDrawingImage('data:image/png;base64,' + 'A'.repeat(180001)), false, '180,000자 초과 이미지 거부');
eq(Logic.isValidDrawingImage('data:image/png;base64,' + 'A'.repeat(179900)), true, '한도 이내 큰 이미지 허용');

// validateDrawingReply: 이미지+획+캡션 통합 검증
let vdr = Logic.validateDrawingReply({ imageData: tinyPng, strokes: [{ color: '#111827', size: 6, points: [[1, 2], [3, 4]] }], caption: '  냥이  ' });
eq(vdr.ok, true, '정상 손그림 답장 페이로드 통과'); eq(vdr.caption, '냥이', '캡션 trim 결과'); eq(vdr.text, '냥이', '답장 text = 캡션'); eq(vdr.strokeCount, 1, 'strokeCount 1');
eq(vdr.strokesJson, JSON.stringify(vdr.strokes), 'strokesJson 직렬화 일치');
vdr = Logic.validateDrawingReply({ imageData: '', strokes: [{ p: [[1, 1]] }] });
eq(vdr.ok, false, '이미지 없으면 거부'); eq(vdr.code, 'no_drawing', 'no_drawing 코드');
vdr = Logic.validateDrawingReply({ imageData: 'http://x/y.png', strokes: [{ p: [[1, 1]] }] });
eq(vdr.code, 'bad_image', '잘못된 이미지 형식 → bad_image');
vdr = Logic.validateDrawingReply({ imageData: tinyPng, strokes: [{ p: [[1, 1]] }], caption: '가'.repeat(121) });
eq(vdr.code, 'caption_too_long', '캡션 길이 초과 → caption_too_long');
vdr = Logic.validateDrawingReply({ imageData: tinyPng, strokes: overStrokes });
eq(vdr.code, 'too_many_strokes', '획 상한 초과 → too_many_strokes');
vdr = Logic.validateDrawingReply({ imageData: 'data:image/png;base64,' + 'A'.repeat(180001), strokes: [{ p: [[1, 1]] }] });
eq(vdr.code, 'drawing_too_large', '이미지 크기 초과 → drawing_too_large');
vdr = Logic.validateDrawingReply({ imageData: tinyPng, strokes: [] });
eq(vdr.code, 'no_strokes', '획 없음 → no_strokes');
vdr = Logic.validateDrawingReply({ imageData: tinyPng, strokes: [{ p: [[1, 1]] }], caption: '' });
eq(vdr.text, '손으로 그린 그림으로 답했어요 🎨', '캡션 비면 기본 답장 문구');

// ───────────────────────────── 18. ⏱️ 60초 타이머 · ⏳ 3분 대기 취소 환불
section('18. ⏱️ 60초 답변 타이머 단계 · ⏳ 3분 취소 환불 · 중복 환불 방지');
eq(Logic.LIMITS.REFUND_WAIT_MS, 180000, '환불 가능 대기 시간 180000ms (3분)');
const cAt = 1000000;
eq(Logic.claimRemainingMs({ at: cAt }, cAt), 60000, '시작 시점 남은 60,000ms');
eq(Logic.claimRemainingMs({ at: cAt }, cAt + 15000), 45000, '15초 경과 → 45,000ms');
eq(Logic.claimRemainingMs({ at: cAt }, cAt + 60000), 0, '60초 경과 → 0 (음수 없음)');
eq(Logic.claimRemainingMs({ at: cAt }, cAt + 99999), 0, '아주 오래 지나도 0');
eq(Logic.claimRemainingMs(null, cAt), 0, 'claim 없음 → 0');
eq(Logic.claimSecondsLeft({ at: cAt }, cAt), 60, '남은 초 시작 60');
eq(Logic.claimSecondsLeft({ at: cAt }, cAt + 45000), 15, '45초 경과 → 15초');
eq(Logic.claimSecondsLeft({ at: cAt }, cAt + 59999), 1, '59.999초 경과 → 1초');
eq(Logic.claimSecondsLeft({ at: cAt }, cAt + 60000), 0, '60초 경과 → 0초');
eq(Logic.claimTimerLevel({ at: cAt }, cAt), 'normal', '시작 → normal(기본)');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 44999), 'normal', '45초(남은 15,001ms) → normal');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 45001), 'warn', '남은 15,000ms → warn(호박색)');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 55000), 'danger', '남은 5,000ms → danger(빨간 펄스)');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 54999), 'warn', '남은 5,001ms → warn');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 60000), 'expired', '60초 경과 → expired');
eq(Logic.claimTimerLevel({ at: cAt }, cAt + 70000), 'expired', '70초 경과 → expired');

let rq2 = { id: 'q1', status: 'waiting', createdAt: 1000 };
eq(Logic.isRefundableWaiting(rq2, 1000 + 179999), false, '2분 59.999초 → 환불 불가');
eq(Logic.isRefundableWaiting(rq2, 1000 + 180000), true, '3분 정확히 → 환불 가능');
eq(Logic.isRefundableWaiting(rq2, 1000 + 200000), true, '3분 초과 → 환불 가능');
eq(Logic.isRefundableWaiting({ id: 'q', status: 'answered', createdAt: 1 }, 999999), false, '답장 완료 질문은 환불 불가');
eq(Logic.isRefundableWaiting({ id: 'q', status: 'canceled', createdAt: 1 }, 999999), false, '이미 취소된 질문은 환불 불가');
eq(Logic.isRefundableWaiting(null, 999999), false, 'null 안전');
eq(Logic.isRefundableWaiting({ id: 'q', status: 'waiting', createdAt: 0 }, 999999), false, 'createdAt 없으면 환불 불가');

let rfT = Logic.applyRefundTickets(2);
eq(rfT.tickets, 3, '환불 2 → 3'); eq(rfT.gained, 1, 'gained=1');
rfT = Logic.applyRefundTickets(9); eq(rfT.tickets, 10, '환불 9 → 10');
rfT = Logic.applyRefundTickets(10); eq(rfT.tickets, 10, '환불 최대 10장 상한 유지'); eq(rfT.gained, 0, '상한에서 gained=0');

const refundMap = {};
let rfo = Logic.applyRefundOnce(2, refundMap, 'q-1');
eq(rfo.refunded, true, '첫 환불 성공'); eq(rfo.tickets, 3, '첫 환불 2 → 3');
refundMap['q-1'] = 123;
rfo = Logic.applyRefundOnce(3, refundMap, 'q-1');
eq(rfo.refunded, false, '같은 질문 id 재환불 차단'); eq(rfo.tickets, 3, '티켓 그대로 3'); eq(rfo.alreadyRefunded, true, 'alreadyRefunded=true');
const refundSet = new Set(['q-a']);
eq(Logic.applyRefundOnce(2, refundSet, 'q-a').refunded, false, 'Set 기반 중복 차단'); eq(Logic.applyRefundOnce(2, refundSet, 'q-b').refunded, true, 'Set 에 없는 id 는 환불');
eq(Logic.applyRefundOnce(2, ['q-x'], 'q-x').refunded, false, '배열 기반 중복 차단');
eq(Logic.applyRefundOnce(2, {}, '').refunded, false, '빈 질문 id 환불 불가');

// Shared.refundOnce — localStorage 환불 기록 + 티켓 상한
(function testSharedRefundOnce() {
  const LR = Shared.storage();
  Object.values(Shared.KEYS).forEach(k => { try { LR.removeItem(k); } catch (e) {} });
  Shared.setAuthUid(null);
  Shared.ensureDailyTickets(T0);
  Shared.setTickets(2);
  eq(Shared.isRefunded('q-demo-1'), false, '환불 전 isRefunded=false');
  let r1 = Shared.refundOnce('q-demo-1');
  eq(r1.refunded, true, 'refundOnce 첫 환불'); eq(r1.gained, 1, 'gained=1'); eq(Shared.getTickets(), 3, '티켓 2 → 3');
  eq(Shared.isRefunded('q-demo-1'), true, '환불 기록 저장');
  let r2 = Shared.refundOnce('q-demo-1');
  eq(r2.refunded, false, '같은 질문 두 번째 refundOnce → 환불 없음'); eq(r2.gained, 0, 'gained=0'); eq(Shared.getTickets(), 3, '티켓 3 유지 (중복 지급 방지)');
  let r3 = Shared.refundOnce('q-demo-2');
  eq(r3.refunded, true, '다른 질문은 환불됨'); eq(Shared.getTickets(), 4, '티켓 3 → 4');
  Shared.setTickets(10);
  let r4 = Shared.refundOnce('q-demo-3');
  eq(r4.refunded, true, '최대 10장에서도 처리됨'); eq(r4.gained, 0, '상한이라 gained=0'); eq(Shared.getTickets(), 10, '티켓 10 유지');
  Object.values(Shared.KEYS).forEach(k => { try { LR.removeItem(k); } catch (e) {} });
})();

// ───────────────────────────── 19. 🆘 위기 키워드 감지
section('19. 🆘 위기 키워드 감지 — 실제 위기 표현 양성 · 일상 과장·농담 음성 · 3개 상담번호');
eq(Logic.CRISIS_RESOURCES.length, 3, '상담 리소스 3개');
eq(Logic.CRISIS_RESOURCES.map(r => r.tel).join(','), '109,15770199,1388', 'tel: 109 / 15770199 / 1388');
eq(Logic.CRISIS_RESOURCES.map(r => r.number).join(','), '109,1577-0199,1388', '표시 번호 109 / 1577-0199 / 1388');
check(Logic.CRISIS_RESOURCES.every(r => r.hours === '24시간'), '세 번호 모두 24시간 안내');
const crisisCases = ['죽고 싶어', '요즘 자살 생각이 들어', '나 자해했어', '더 이상 살고 싶지 않아', '사라지고 싶다', '유서를 써뒀어', '극단적 선택을 생각해', 'I want to kill myself', '번개탄 사러 갈래', '내 인생을 끝내고 싶어', '목숨을 끊고 싶어', '뛰어내리고 싶어'];
crisisCases.forEach(t => eq(Logic.detectCrisisKeyword(t).crisis, true, '양성: ' + t));
const dc = Logic.detectCrisisKeyword('죽고 싶어');
eq(dc.tag, 'death_wish', '태그 death_wish'); eq(dc.matched, '죽고 싶', '매치된 키워드'); eq(dc.resources.length, 3, '리소스 3개 반환');
eq(Logic.detectCrisisKeyword('오늘 수업에서 자살예방 교육 받았어').crisis, false, '음성: 자살예방 교육 언급');
const safeCases = ['', '   ', '배고파 죽겠다', '공부하기 싫어 죽겠어', '오늘 진짜 웃겨 죽겠다', '죽을 맛이다', '죽는 줄 알았네', '이 문제 죽어도 못 풀어', '죽을래? ㅋㅋㅋ', '안 죽고 싶어', '죽고 싶지 않아', '자포자기하지 말자', '오늘 저녁 메뉴 추천해줘', '이치카를 귀엽게 그려줘', null];
safeCases.forEach((t, i) => eq(Logic.detectCrisisKeyword(t).crisis, false, '음성(오탐 없음): ' + JSON.stringify(t)));
eq(Logic.detectCrisisKeyword('').resources.length, 0, '평소 질문은 리소스 빈 배열');

// ───────────────────────────── 13. DemoStore 통합 (티켓 소모·충전·투표)
section('13. DemoStore 통합 흐름 (티켓 · 답장 · 투표 · 잠금)');
(async function demoStoreFlow() {
  const LS = Shared.storage();
  Shared.setAuthUid(null);
  ['humanai:demo:v1','humanai:tickets','humanai:lastTicketRefillDate','humanai:myVotes','humanai:cooldowns','humanai:alias','humanai:clientId','humanai:authUid','humanai:localAccounts','humanai:referrals','humanai:redeemedRef','humanai:referralClaims','humanai:invitedCount'].forEach(k => { try { LS.removeItem(k); } catch (e) {} });
  const demo = DemoStore;
  await demo.init();
  let s = demo.getState();
  eq(s.mode, 'demo', '모드 demo');
  eq(s.tickets, 2, '초기 질문권 2장');
  eq(s.questions.length, 10, '시드 10개 로드 (손그림 샘플 포함)');
  const cid = demo.getClientId();

  // 대기 질문이 있으니 질문하면 1장 소모
  let res = await demo.addQuestion('첫 번째 질문이에요');
  eq(res.ok, true, '질문 성공'); eq(res.cost, 1, '티켓 1장 소모'); eq(res.free, false, '유료');
  eq(res.tickets, 1, '티켓 2 → 1');
  s = demo.getState();
  eq(s.tickets, 1, '상태 티켓 1');
  const myQ = res.question;
  eq(myQ.askedBy, cid, '내 질문으로 기록');
  const waitingOthers = Logic.countWaitingOthers(s.questions, cid);
  eq(waitingOthers, 3, '남의 대기 질문 3개 (내 질문 제외)');

  // 쿨다운으로 바로 재질문 차단
  res = await demo.addQuestion('바로 또 질문');
  eq(res.ok, false, '10초 쿨다운 차단'); eq(res.code, 'cooldown', '코드 cooldown');

  // 쿨다운 우회: cooldowns 리셋 후 두 번째 질문 → 티켓 0
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  res = await demo.addQuestion('두 번째 질문이에요');
  eq(res.ok, true, '두 번째 질문 성공'); eq(res.cost, 1, '1장 소모'); eq(res.tickets, 0, '티켓 1 → 0');

  // 티켓 0 + 남의 대기 질문 있음 → 차단
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  res = await demo.addQuestion('세 번째 질문은 막혀야 해요');
  eq(res.ok, false, '티켓 0 · 대기 질문 있음 → 질문 차단'); eq(res.code, 'no_ticket', '코드 no_ticket');
  check(res.message.indexOf('질문권이 다 떨어졌어요!') !== -1, 'no_ticket 안내 문구');

  // 답장할 질문 점유
  const target = demo.getState().questions.find(q => q.status === 'waiting' && q.askedBy !== cid);
  res = await demo.claimQuestion(target.id);
  eq(res.ok, true, '질문 점유 성공');
  s = demo.getState();
  eq(Logic.claimState(s.questions.find(q => q.id === target.id), cid, Date.now()), 'mine', '점유 상태 mine');

  // 답장 전송 → +1 티켓
  res = await demo.answerQuestion(target.id, '결론부터 말씀드리면, 테스트입니다.');
  eq(res.ok, true, '답장 전송 성공'); eq(res.ticketGained, 1, '티켓 +1'); eq(res.tickets, 1, '티켓 0 → 1');
  s = demo.getState();
  const answered = s.questions.find(q => q.id === target.id);
  eq(answered.status, 'answered', '질문 상태 answered'); eq(answered.reply.authorId, cid, '답장 작성자 내 클라이언트');
  eq(answered.reply.votes.fooled, 0, '새 답장 fooled 0');

  // 3초 답장 쿨다운
  const target2 = demo.getState().questions.find(q => q.status === 'waiting' && q.askedBy !== cid);
  await demo.claimQuestion(target2.id);
  res = await demo.answerQuestion(target2.id, '빠른 연속 답장');
  eq(res.ok, false, '답장 3초 쿨다운 차단'); eq(res.code, 'cooldown', '코드 cooldown');

  // 대시보드 통계
  const stats = Logic.tallySync(demo.getState().questions, cid);
  eq(stats.answeredCount, 1, '내가 답한 질문 1');

  // 투표: 속았다 +1 → 사람 같다로 변경 → 취소
  res = await demo.vote(target.id, 'fooled');
  eq(res.ok, true, '투표(속았다) 성공'); eq(res.stats.fooled, 1, 'fooled 1'); eq(res.stats.human, 0, 'human 0');
  res = await demo.vote(target.id, 'human');
  eq(res.stats.fooled, 0, '변경 시 fooled 0'); eq(res.stats.human, 1, '변경 시 human 1');
  res = await demo.vote(target.id, 'human');
  eq(res.stats.human, 0, '같은 투표 재클릭 → 취소'); eq(res.myVote, null, 'myVote null');
  eq(demo.getState().myVotes[target.id], undefined, 'myVotes 저장 제거');

  // 신고
  res = await demo.report('reply', target.id, '도배/광고');
  eq(res.ok, true, '신고 저장 성공');
  eq(demo.getState().reports.length, 1, 'reports 1건');

  // 알바명 변경
  res = await demo.setAlias('알바 #777');
  eq(res.ok, true, '알바명 변경'); eq(demo.getState().alias, '알바 #777', '변경된 알바명');

  // 다른 사람이 유효 점유 중인 질문은 못 집는다
  const target3 = demo.getState().questions.find(q => q.status === 'waiting' && q.askedBy !== cid && q.claim == null);
  const raw = JSON.parse(LS.getItem('humanai:demo:v1'));
  const rawQ = raw.questions.find(q => q.id === target3.id);
  rawQ.claim = { by: 'other-client', alias: '알바 #999', at: Date.now() };
  LS.setItem('humanai:demo:v1', JSON.stringify(raw));
  demo.resetDemo; // no-op
  // 내부 상태를 다시 읽도록 init 재호출 (저장소 새로고침)
  await demo.init();
  res = await demo.claimQuestion(target3.id);
  eq(res.ok, false, '다른 알바 점유 중 질문 점유 거부'); eq(res.code, 'claimed', '코드 claimed');

  // 만료된 남의 점유는 가져올 수 있다
  const raw2 = JSON.parse(LS.getItem('humanai:demo:v1'));
  raw2.questions.find(q => q.id === target3.id).claim.at = Date.now() - 130000;
  LS.setItem('humanai:demo:v1', JSON.stringify(raw2));
  await demo.init();
  res = await demo.claimQuestion(target3.id);
  eq(res.ok, true, '만료된 점유는 가져올 수 있음');

  // 대기 질문이 0개면 티켓 0장이어도 무료 질문
  const raw3 = JSON.parse(LS.getItem('humanai:demo:v1'));
  raw3.questions.forEach(q => { if (q.status === 'waiting') { q.status = 'answered'; q.reply = { text: '임시', alias: '알바 #1', authorId: 'x', createdAt: Date.now(), votes: { fooled: 0, human: 0 } }; q.claim = null; } });
  raw3.questions = raw3.questions.filter(q => q.askedBy === cid);
  LS.setItem('humanai:demo:v1', JSON.stringify(raw3));
  Shared.setTickets(0);
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await demo.init();
  res = await demo.addQuestion('대기 질문이 없을 때의 무료 질문');
  eq(res.ok, true, '대기 질문 0 · 티켓 0 → 무료 질문 허용'); eq(res.free, true, 'free=true'); eq(res.cost, 0, 'cost=0'); eq(res.tickets, 0, '티켓은 그대로 0');

  // ── 🛡️ 관리자 흐름 (체험 모드) ──
  section('16-b. DemoStore 관리자 흐름 — 2차 비밀번호 해시 · 신고 처리 · 질문 삭제 · 공지/점검 · 질문권 보너스');
  const LA = StoreModule.LocalAuth;
  Shared.setAuthUid(null);
  await demo.resetDemo();
  ['humanai:adminConfig','humanai:siteStatus','humanai:bonusApplied','humanai:localAccounts'].forEach(k => { try { LS.removeItem(k); } catch (e) {} });
  let r0 = await LA.signUp({ alias: '친구알바', username: 'friend1', email: 'friend@example.com', password: 'secret1', keepLoggedIn: true });
  eq(r0.ok, true, '일반 사용자 가입'); const friendUid = r0.user.uid;
  eq((await demo.adminFetchReports()).code, 'forbidden', '일반 계정 → 신고 목록 forbidden');
  eq((await demo.adminGetConfig()).code, 'forbidden', '일반 계정 → 관리자 설정 forbidden');
  eq((await demo.deleteQuestion('seed-q1')).code, 'forbidden', '일반 계정 → 질문 삭제 forbidden');
  eq((await demo.adminGrantBonus(friendUid, 2)).code, 'forbidden', '일반 계정 → 질문권 지급 forbidden');
  await LA.signOut();
  let rA = await LA.signUp({ alias: '관리자', username: 'adminuser', email: 'phjnsa0412@gmail.com', password: 'secret1', keepLoggedIn: true });
  eq(rA.ok, true, '관리자 계정 가입'); const adminUid = rA.user.uid;
  check(Logic.isAdminUser(LA.currentUser()), '관리자 계정 isAdminUser true');
  const saltD = Logic.generateAdminSalt();
  const cfgD = Logic.buildAdminConfig('2468', saltD, 1700000000000, 'phjnsa0412@gmail.com');
  let rAdm = await demo.adminSetConfig(cfgD);
  eq(rAdm.ok, true, '관리자 2차 비밀번호 저장'); eq(rAdm.config.configured, true, 'configured true');
  const rawAdm = LS.getItem('humanai:adminConfig');
  check(rawAdm.indexOf('2468') === -1, '저장된 관리자 설정에 평문 비밀번호 없음');
  const parsedAdm = JSON.parse(rawAdm);
  eq(parsedAdm.passHash, Logic.adminPassDigest('2468', parsedAdm.salt), 'passHash = 솔트+SHA-256 해시');
  rAdm = await demo.adminGetConfig();
  eq(Logic.verifyAdminPassword('2468', rAdm.config), true, '설정 후 2차 비밀번호 검증 통과');
  eq(Logic.verifyAdminPassword('0000', rAdm.config), false, '틀린 2차 비밀번호 거부');
  await LA.signOut();
  await demo.report('reply', 'seed-q1', '욕설/비하');
  await demo.report('question', 'seed-w1', '도배/광고');
  Shared.setAuthUid(adminUid, true);
  let reps = await demo.adminFetchReports();
  eq(reps.ok, true, '관리자 신고 목록 조회'); eq(reps.reports.length, 2, '신고 2건');
  check(reps.reports[0].createdAt >= reps.reports[1].createdAt, '신고 최신순');
  eq(Logic.reportPreviewText(reps.reports.find(r => r.targetId === 'seed-q1'), demo.getState().questions).text.startsWith('A. '), true, '답장 신고 미리보기 A.');
  eq(Logic.reportPreviewText(reps.reports.find(r => r.targetId === 'seed-w1'), demo.getState().questions).text.startsWith('Q. '), true, '질문 신고 미리보기 Q.');
  await demo.deleteQuestion('seed-w1');
  check(!demo.getState().questions.some(q => q.id === 'seed-w1'), '대기 질문 삭제됨');
  await demo.deleteQuestion('seed-q1');
  check(!demo.getState().questions.some(q => q.id === 'seed-q1'), '답장 질문 삭제됨');
  let ridAdmin = reps.reports[0].id;
  rAdm = await demo.adminDeleteReport(ridAdmin);
  eq(rAdm.ok, true, '신고 처리 완료'); eq(demo.getState().reports.length, 1, '신고 1건 남음');
  rAdm = await demo.adminSaveSiteStatus({ notice: '주말 이벤트 진행 중!', noticeEnabled: true, maintenance: false, maintenanceMessage: '점검 중입니다' });
  eq(rAdm.ok, true, '공지 배너 저장'); eq(Logic.noticeBannerText(demo.getState().status), '주말 이벤트 진행 중!', '공지 배너 ON 반영');
  rAdm = await demo.adminSaveSiteStatus({ notice: '주말 이벤트 진행 중!', noticeEnabled: true, maintenance: true, maintenanceMessage: '잠시 점검할게요' });
  eq(Logic.maintenanceOverlayVisible(demo.getState().status, false), true, '점검 ON → 방문자 오버레이');
  eq(Logic.maintenanceOverlayVisible(demo.getState().status, true), false, '점검 ON → 관리자는 통과');
  eq(demo.getState().status.maintenanceMessage, '잠시 점검할게요', '점검 문구 저장');
  eq(Logic.maintenanceMessageText(demo.getState().status), '잠시 점검할게요', '점검 문구 노출');
  let usAdmin = await demo.adminFetchUsers();
  eq(usAdmin.ok, true, '사용자 목록 조회'); eq(usAdmin.users.length, 2, '로컬 계정 2명');
  const friendRow = usAdmin.users.find(u => u.uid === friendUid);
  check(!!friendRow && friendRow.email === 'friend@example.com', '사용자 목록에 이메일 표시');
  rAdm = await demo.adminGrantBonus(friendUid, 2);
  eq(rAdm.ok, true, '친구 +2 지급'); eq(rAdm.bonusTickets, 2, 'bonusTickets 2');
  rAdm = await demo.adminGrantBonus(friendUid, 5);
  eq(rAdm.bonusTickets, 7, '+5 누적 → 7');
  await LA.signOut();
  Shared.setAuthUid(friendUid, true);
  Shared.setTickets(2);
  const fstate = demo.getState();
  eq(fstate.bonus.bonusTickets, 7, '친구 상태에 bonusTickets 7');
  let syncRes = Logic.computeBonusSync(null, fstate.bonus, fstate.tickets);
  eq(syncRes.tickets, 9, '질문권 2 + 보너스 7 = 9'); Shared.setTickets(syncRes.tickets); Shared.setBonusApplied(friendUid, syncRes.applied);
  syncRes = Logic.computeBonusSync(Shared.getBonusApplied(friendUid), fstate.bonus, Shared.getTickets());
  eq(syncRes.changed, false, '같은 nonce 는 다시 지급하지 않음');
  Shared.setAuthUid(adminUid, true);
  rAdm = await demo.adminGrantBonus(friendUid, 0);
  eq(rAdm.ok, true, '초기화 성공'); eq(rAdm.bonusTickets, 0, 'bonusTickets 0');
  Shared.setAuthUid(friendUid, true);
  const fstate2 = demo.getState();
  syncRes = Logic.computeBonusSync(Shared.getBonusApplied(friendUid), fstate2.bonus, Shared.getTickets());
  eq(syncRes.reason, 'reset', '초기화 동기화 reason reset'); eq(syncRes.tickets, 2, '질문권 기본 2장으로 초기화');
  Shared.setAuthUid(adminUid, true);
  Shared.setTickets(2);
  rAdm = await demo.adminGrantBonus(adminUid, 5);
  eq(rAdm.bonusTickets, 5, '관리자 본인 +5');
  const astate = demo.getState();
  syncRes = Logic.computeBonusSync(Shared.getBonusApplied(adminUid), astate.bonus, astate.tickets);
  eq(syncRes.tickets, 7, '관리자 본인 티켓 2 + 5 = 7');
  Shared.setTickets(2);
  Shared.setBonusApplied(adminUid, null);
  await LA.signOut();
  Shared.setAuthUid(null);

  // ── 🎨 v1.1 손그림 질문/답장 · ⏳ 3분 대기 취소 환불 ──
  section('17-b. DemoStore v1.1 — 손그림 질문(kind:drawing) · 손그림 답장 · 3분 대기 취소/환불(중복 방지)');
  Shared.setAuthUid(null);
  Object.values(Shared.KEYS).forEach(k => { try { LS.removeItem(k); } catch (e) {} });
  await demo.init();
  const cidD = demo.getClientId();
  res = await demo.addQuestion('이치카를 귀엽게 그려줘!', { kind: 'drawing' });
  eq(res.ok, true, '손그림 질문 등록 성공'); eq(res.question.kind, 'drawing', '질문 kind=drawing');
  eq(res.cost, 1, '손그림 요청도 질문권 1장 소모'); eq(res.tickets, 1, '티켓 2→1');
  let rawD = JSON.parse(LS.getItem('humanai:demo:v1'));
  eq(rawD.questions.find(q => q.id === res.question.id).kind, 'drawing', '저장된 손그림 질문 kind=drawing');
  const myDrawQ = res.question;
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  res = await demo.addQuestion('일반 질문이에요', {});
  eq(res.ok, true, '일반 질문 등록'); eq(res.question.kind, 'text', 'kind 생략 시 기본 text');

  // 다른 사람이 올린 손그림 질문을 점유 → 손그림 답장
  rawD = JSON.parse(LS.getItem('humanai:demo:v1'));
  rawD.questions.push({ id: 'q-draw-other', text: '고양이를 그려줘', kind: 'drawing', createdAt: Date.now(), status: 'waiting', askedBy: 'someone-else', claim: null, reply: null });
  rawD.questions.push({ id: 'q-draw-bad', text: '잘못된 그림 테스트', kind: 'drawing', createdAt: Date.now(), status: 'waiting', askedBy: 'someone-else', claim: null, reply: null });
  LS.setItem('humanai:demo:v1', JSON.stringify(rawD));
  await demo.init();
  res = await demo.claimQuestion('q-draw-other');
  eq(res.ok, true, '손그림 질문 점유 성공');
  const dPng = 'data:image/png;base64,' + 'A'.repeat(100);
  const dStrokes = JSON.stringify(Logic.compactStrokes([{ color: '#ef4444', size: 6, points: [[10, 10], [100, 100]] }]));
  const beforeDrawAns = Shared.getTickets();
  res = await demo.answerQuestion('q-draw-other', '', { drawing: { data: dPng, caption: '냥이 그렸어요', strokes: dStrokes } });
  eq(res.ok, true, '손그림 답장 전송 성공'); eq(res.ticketGained, 1, '손그림 답장도 질문권 +1'); eq(Shared.getTickets(), beforeDrawAns + 1, '티켓 +1 반영');
  const answeredDraw = demo.getState().questions.find(q => q.id === 'q-draw-other');
  eq(answeredDraw.status, 'answered', '손그림 답장 상태 answered');
  eq(answeredDraw.reply.drawingData, dPng, 'reply.drawingData 저장');
  eq(answeredDraw.reply.drawingCaption, '냥이 그렸어요', 'reply.drawingCaption 저장');
  eq(answeredDraw.reply.drawingStrokes, dStrokes, 'reply.drawingStrokes 저장');
  eq(answeredDraw.reply.text, '냥이 그렸어요', '답장 text = 캡션');
  eq(answeredDraw.reply.votes.fooled, 0, '손그림 답장 votes.fooled 0');
  check(Logic.sortFeed(demo.getState().questions, 'latest').some(q => q.id === 'q-draw-other'), '손그림 답장이 피드에 포함');

  // 잘못된 손그림 페이로드는 거부 (이미지 형식 오류 · 획 없음)
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await demo.claimQuestion('q-draw-bad');
  res = await demo.answerQuestion('q-draw-bad', '', { drawing: { data: 'http://evil/x.png', caption: '', strokes: dStrokes } });
  eq(res.ok, false, '잘못된 이미지 data URL 거부'); eq(res.code, 'bad_image', '코드 bad_image');
  res = await demo.answerQuestion('q-draw-bad', '', { drawing: { data: dPng, caption: '', strokes: '[]' } });
  eq(res.ok, false, '획 없는 손그림 답장 거부'); eq(res.code, 'no_strokes', '코드 no_strokes');

  // ⏳ 3분 대기 취소 & 환불
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  res = await demo.addQuestion('3분 지나면 취소하고 환불받을 질문');
  eq(res.ok, true, '취소용 질문 등록');
  const cancelQid = res.question.id;
  const ticketsBeforeCancel = Shared.getTickets();
  res = await demo.cancelQuestion(cancelQid);
  eq(res.ok, false, '3분 전에는 취소 불가'); eq(res.code, 'not_elapsed', '코드 not_elapsed');
  // 3분 이상 지난 것으로 시간 backdate
  rawD = JSON.parse(LS.getItem('humanai:demo:v1'));
  rawD.questions.find(q => q.id === cancelQid).createdAt = Date.now() - 181000;
  rawD.questions.find(q => q.id === 'seed-w1').createdAt = Date.now() - 181000;
  LS.setItem('humanai:demo:v1', JSON.stringify(rawD));
  await demo.init();
  res = await demo.cancelQuestion('seed-w1');
  eq(res.ok, false, '남의 질문은 취소 불가'); eq(res.code, 'not_owner', '코드 not_owner');
  res = await demo.cancelQuestion(cancelQid);
  eq(res.ok, true, '3분 지난 내 질문 취소 성공'); eq(res.refunded, true, '질문권 환불됨'); eq(res.gained, 1, '환불 +1');
  eq(res.question.status, 'canceled', '질문 상태 canceled'); check(typeof res.question.canceledAt === 'number', 'canceledAt 기록');
  eq(Shared.getTickets(), Math.min(10, ticketsBeforeCancel + 1), '환불 후 티켓 +1');
  const canceledNow = demo.getState().questions.find(q => q.id === cancelQid);
  eq(canceledNow.status, 'canceled', '상태에 canceled 반영');
  eq(Logic.countWaitingOthers(demo.getState().questions, cidD), 4, '취소된 내 질문은 대기 수에 포함 안 됨(다른 대기 4개)');
  check(!demo.getState().questions.some(q => q.status === 'waiting' && q.id === cancelQid), '취소된 질문은 대기 목록에서 사라짐');
  check(!Logic.sortFeed(demo.getState().questions, 'latest').some(q => q.id === cancelQid), '취소된 질문은 피드에도 없음');
  const ticketsAfterCancel = Shared.getTickets();
  res = await demo.cancelQuestion(cancelQid);
  eq(res.ok, false, '이미 취소된 질문 재취소 거부'); eq(res.code, 'not_waiting', '코드 not_waiting');
  eq(Shared.getTickets(), ticketsAfterCancel, '재취소 시 추가 환불 없음');
  let againRefund = Shared.refundOnce(cancelQid);
  eq(againRefund.refunded, false, '같은 질문 id 환불 재시도 차단'); eq(Shared.getTickets(), ticketsAfterCancel, '티켓 변화 없음(중복 환불 방지)');
  await demo.resetDemo();
  Shared.setAuthUid(null);

  finish();
})();

function finish() {
  console.log('\n════════════════════════════════════════');
  console.log('통과: ' + passed + '  실패: ' + failures.length);
  if (failures.length) {
    console.log('실패 목록:');
    failures.forEach(f => console.log('  - ' + f));
    process.exit(1);
  }
  console.log('모든 로직 테스트 통과 ✅');
  process.exit(0);
}
