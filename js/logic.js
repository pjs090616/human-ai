/*
 * 휴먼AI — 순수 로직 모음 (DOM/저장소 의존 없음, Node 테스트에서도 그대로 사용)
 * 검증 · 개인정보/욕설 필터 · 쿨다운 · 정렬 · 투표 통계 · 점유(claim) 잠금 · 시드 데이터
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.HumanAILogic = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var LIMITS = {
    MAX_QUESTION: 300,
    MAX_REPLY: 500,
    MAX_ALIAS: 12,
    QUESTION_COOLDOWN_MS: 10000,
    REPLY_COOLDOWN_MS: 3000,
    CLAIM_TTL_MS: 60000,          // ⏱️ 답변 제한 시간 60초 (만료되면 다른 알바가 바로 집을 수 있음)
    REFUND_WAIT_MS: 180000,       // ⏳ 3분 넘게 대기한 내 질문은 취소 + 질문권 환불 가능
    DRAWING_MAX_IMAGE_CHARS: 180000,
    DRAWING_MAX_STROKE_CHARS: 120000,
    DRAWING_MAX_STROKES: 120,
    DRAWING_MAX_POINTS: 1500,
    DRAWING_MAX_CAPTION: 120,
    INITIAL_TICKETS: 2,
    MAX_TICKETS: 10
  };

  // 🎨 손그림 모드 — 12가지 색상 · 브러시 굵기 3단계 · 캔버스 논리 크기(4:3)
  var DRAWING_COLORS = [
    '#111827', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6',
    '#0ea5e9', '#3b82f6', '#6366f1', '#a855f7', '#ec4899', '#78350f'
  ];
  var DRAWING_BRUSH_SIZES = [3, 6, 12];
  var DRAWING_CANVAS = { width: 400, height: 300 };

  var REPORT_REASONS = ['욕설/비하', '개인정보 노출', '음란/불쾌', '도배/광고'];

  var PROMPT_CHIPS = [
    '오늘 저녁 메뉴 추천해줘',
    '공부하기 싫은데 정신 번쩍 들게 혼내줘',
    '삶의 의미가 뭐야?',
    '이치카 매력을 3줄로 설명해줘',
    '고백하면 성공할 확률 계산해줘',
    '지금 당장 물 마셔야 하는 이유 3개 알려줘'
  ];

  var AI_PHRASES = [
    '좋은 질문입니다!',
    '분석 결과,',
    '결론부터 말씀드리면,',
    '다만 주의할 점은,',
    '도움이 되셨다면 좋겠습니다.',
    '죄송합니다. 저는 언어 모델로서',
    '조금 더 구체적으로 말씀해 주시면'
  ];

  var THINKING_STATUSES = [
    '신경망 예열 중...',
    '지식 DB 검색 중...',
    '가끔 커피 마시는 중...',
    '문맥 파악하는 척 중...',
    '양자 계산기 두드리는 중...',
    '인간미 충전 중...',
    '최적의 답변 고르는 중...',
    'GPU 온도 확인 중...'
  ];

  // ---------------------------------------------------------------- 기본 유틸
  function normalize(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  function charLength(text) {
    return Array.from(String(text == null ? '' : text)).length;
  }

  // ---------------------------------------------------------------- 욕설 필터
  var KO_PROFANITY = [
    '시발', '씨발', '시봘', '씨봘', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '빡대가리',
    '개새끼', '개새기', '씹새끼', '좆', '좇', '지랄', '염병', '꺼져', '닥쳐',
    '미친놈', '미친년', '또라이', '닭쳐', '개같', '야동', '포르노', '창녀', '걸레'
  ];
  var EN_PROFANITY_RE = /\b(fuck|fucking|shit|bitch|asshole|bastard|dick|cunt)\b/i;

  function compact(text) {
    return String(text == null ? '' : text).toLowerCase().replace(/[\s.,_,\-,!,?,~,*,^,+,',",·]/g, '');
  }

  function containsProfanity(text) {
    var raw = String(text == null ? '' : text);
    if (EN_PROFANITY_RE.test(raw)) return true;
    var c = compact(raw);
    for (var i = 0; i < KO_PROFANITY.length; i++) {
      if (c.indexOf(KO_PROFANITY[i]) !== -1) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- 개인정보 필터
  var EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/;
  var RRN_RE = /(?<!\d)\d{6}[-\s]?[1-4]\d{6}(?!\d)/;
  var PHONE_RAW_RE = /(?:\+?82[-\s]?)?0?1[016789][-.\s]?\d{3,4}[-.\s]?\d{4}/;

  function detectPII(text) {
    var raw = String(text == null ? '' : text);
    if (EMAIL_RE.test(raw)) return { pii: true, type: 'email' };
    if (PHONE_RAW_RE.test(raw)) return { pii: true, type: 'phone' };
    if (RRN_RE.test(raw)) return { pii: true, type: 'resident' };
    var digits = raw.replace(/\D/g, '');
    // 01012345678 / 0111234567 같은 구분자 없는 휴대폰 번호
    if (/01[016789]\d{7,8}/.test(digits)) return { pii: true, type: 'phone' };
    return { pii: false, type: null };
  }

  // ---------------------------------------------------------------- 검증
  function validateText(text, kind) {
    var isReply = kind === 'reply';
    var max = isReply ? LIMITS.MAX_REPLY : LIMITS.MAX_QUESTION;
    var value = normalize(text);
    if (!value) {
      return { ok: false, code: 'empty', error: isReply ? '답장 내용을 입력해 주세요.' : '질문을 입력해 주세요.', value: value };
    }
    if (charLength(value) > max) {
      return { ok: false, code: 'too_long', error: '최대 ' + max + '자까지 입력할 수 있어요. (현재 ' + charLength(value) + '자)', value: value };
    }
    if (containsProfanity(value)) {
      return { ok: false, code: 'profanity', error: '욕설이나 비하 표현은 사용할 수 없어요. 착하게 써 주세요 🙏', value: value };
    }
    if (detectPII(value).pii) {
      return { ok: false, code: 'pii', error: '전화번호·이메일·주민번호 같은 개인정보는 입력하지 마세요. (안전을 위해 차단했어요)', value: value };
    }
    return { ok: true, code: null, error: null, value: value };
  }

  function validateQuestion(text) { return validateText(text, 'question'); }
  function validateReply(text) { return validateText(text, 'reply'); }

  function validateAlias(name) {
    var value = normalize(name);
    if (!value) return { ok: false, code: 'empty', error: '알바명을 입력해 주세요.', value: value };
    if (charLength(value) > LIMITS.MAX_ALIAS) {
      return { ok: false, code: 'too_long', error: '알바명은 최대 ' + LIMITS.MAX_ALIAS + '자까지 가능해요.', value: value };
    }
    if (containsProfanity(value)) {
      return { ok: false, code: 'profanity', error: '알바명에 욕설은 넣을 수 없어요.', value: value };
    }
    if (detectPII(value).pii) {
      return { ok: false, code: 'pii', error: '알바명에 전화번호·이메일은 넣지 마세요.', value: value };
    }
    return { ok: true, code: null, error: null, value: value };
  }

  // ---------------------------------------------------------------- 쿨다운
  function checkCooldown(lastAt, now, cooldownMs) {
    var last = Number(lastAt) || 0;
    var t = typeof now === 'number' ? now : Date.now();
    var elapsed = t - last;
    if (!last || elapsed >= cooldownMs) return { ok: true, remainingMs: 0, seconds: 0 };
    var remaining = cooldownMs - elapsed;
    return { ok: false, remainingMs: remaining, seconds: Math.ceil(remaining / 1000) };
  }

  // ---------------------------------------------------------------- 시간 표시
  function formatWait(createdAt, now) {
    var diff = Math.max(0, (typeof now === 'number' ? now : Date.now()) - (Number(createdAt) || 0));
    var sec = Math.floor(diff / 1000);
    if (sec < 60) return '방금 전';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + '분 대기 중';
    var hour = Math.floor(min / 60);
    if (hour < 24) return hour + '시간 대기 중';
    return Math.floor(hour / 24) + '일 대기 중';
  }

  function formatRelative(ts, now) {
    var diff = Math.max(0, (typeof now === 'number' ? now : Date.now()) - (Number(ts) || 0));
    var sec = Math.floor(diff / 1000);
    if (sec < 60) return '방금 전';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + '분 전';
    var hour = Math.floor(min / 60);
    if (hour < 24) return hour + '시간 전';
    var day = Math.floor(hour / 24);
    if (day < 30) return day + '일 전';
    return Math.floor(day / 30) + '개월 전';
  }

  // ---------------------------------------------------------------- 투표 통계
  function computeVoteStats(votes) {
    var fooled = Math.max(0, Number(votes && votes.fooled) || 0);
    var human = Math.max(0, Number(votes && votes.human) || 0);
    var total = fooled + human;
    var fooledPct = total ? Math.round((fooled / total) * 100) : 0;
    var humanPct = total ? 100 - fooledPct : 0;
    return { fooled: fooled, human: human, total: total, fooledPct: fooledPct, humanPct: humanPct };
  }

  // ---------------------------------------------------------------- 피드 정렬
  function sortFeed(list, mode) {
    var arr = (Array.isArray(list) ? list.slice() : []).filter(function (q) {
      return q && q.status === 'answered' && q.reply;
    });
    function votes(q) { return computeVoteStats(q.reply && q.reply.votes); }
    function created(q) { return Number(q.reply && q.reply.createdAt) || Number(q.createdAt) || 0; }
    if (mode === 'fooled') {
      arr.sort(function (a, b) {
        var va = votes(a), vb = votes(b);
        return (vb.fooled - va.fooled) || (vb.fooledPct - va.fooledPct) || (vb.total - va.total) || (created(b) - created(a));
      });
    } else if (mode === 'popular') {
      arr.sort(function (a, b) {
        var va = votes(a), vb = votes(b);
        return (vb.total - va.total) || (vb.fooled - va.fooled) || (created(b) - created(a));
      });
    } else {
      arr.sort(function (a, b) { return (created(b) - created(a)) || (Number(b.createdAt) - Number(a.createdAt)); });
    }
    return arr;
  }

  // ---------------------------------------------------------------- 점유(claim) 잠금
  function isClaimActive(claim, now, ttlMs) {
    if (!claim || typeof claim !== 'object') return false;
    var at = Number(claim.at);
    if (!at || !isFinite(at)) return false;
    var t = typeof now === 'number' ? now : Date.now();
    var ttl = typeof ttlMs === 'number' ? ttlMs : LIMITS.CLAIM_TTL_MS;
    return t - at < ttl;
  }

  function claimState(question, clientId, now) {
    if (!question || question.status !== 'waiting') return 'answered';
    if (!isClaimActive(question.claim, now)) return 'free';
    return question.claim.by === clientId ? 'mine' : 'other';
  }

  // ⏱️ 60초 답변 타이머 — 남은 ms / 남은 초(올림) / 단계(normal·warn ≤15초·danger ≤5초·expired)
  function claimRemainingMs(claim, now, ttlMs) {
    if (!claim || typeof claim !== 'object') return 0;
    var at = Number(claim.at);
    if (!at || !isFinite(at)) return 0;
    var t = typeof now === 'number' ? now : Date.now();
    var ttl = typeof ttlMs === 'number' ? ttlMs : LIMITS.CLAIM_TTL_MS;
    return Math.max(0, ttl - Math.max(0, t - at));
  }

  function claimSecondsLeft(claim, now, ttlMs) {
    var ms = claimRemainingMs(claim, now, ttlMs);
    return ms <= 0 ? 0 : Math.ceil(ms / 1000);
  }

  function claimTimerLevel(claim, now, ttlMs) {
    var ms = claimRemainingMs(claim, now, ttlMs);
    if (ms <= 0) return 'expired';
    if (ms <= 5000) return 'danger';
    if (ms <= 15000) return 'warn';
    return 'normal';
  }

  // ⏳ 3분 이상 대기 중인 질문 → 질문 취소 & 질문권 환불 가능
  function isRefundableWaiting(question, now) {
    if (!question || question.status !== 'waiting') return false;
    var created = Number(question.createdAt) || 0;
    var t = typeof now === 'number' ? now : Date.now();
    if (!created) return false;
    return (t - created) >= LIMITS.REFUND_WAIT_MS;
  }

  function applyRefundTickets(tickets) {
    var before = normalizeTickets(tickets);
    var after = Math.min(LIMITS.MAX_TICKETS, before + 1);
    return { tickets: after, gained: after - before };
  }

  /** 질문 취소 환불 1회 보장 — refundedIds(Set·배열·객체)에 qid 가 없을 때만 +1 지급 */
  function applyRefundOnce(tickets, refundedIds, qid) {
    var id = String(qid || '');
    var has = false;
    if (refundedIds instanceof Set) has = refundedIds.has(id);
    else if (Array.isArray(refundedIds)) has = refundedIds.indexOf(id) !== -1;
    else if (refundedIds && typeof refundedIds === 'object') has = Object.prototype.hasOwnProperty.call(refundedIds, id);
    if (!id || has) return { refunded: false, tickets: normalizeTickets(tickets), gained: 0, alreadyRefunded: !!id };
    var res = applyRefundTickets(tickets);
    return { refunded: true, tickets: res.tickets, gained: res.gained, alreadyRefunded: false };
  }

  // ---------------------------------------------------------------- 대시보드 통계
  function tallySync(questions, clientId) {
    var answeredCount = 0, fooledCount = 0, humanCount = 0;
    (Array.isArray(questions) ? questions : []).forEach(function (q) {
      if (q && q.reply && q.reply.authorId === clientId) {
        answeredCount++;
        var s = computeVoteStats(q.reply.votes);
        fooledCount += s.fooled;
        humanCount += s.human;
      }
    });
    var totalVotes = fooledCount + humanCount;
    var syncRate = totalVotes ? Math.round((fooledCount / totalVotes) * 100) : 0;
    return { answeredCount: answeredCount, fooledCount: fooledCount, humanCount: humanCount, totalVotes: totalVotes, syncRate: syncRate };
  }

  // ---------------------------------------------------------------- 알바명 · 공유
  function generateAlias(random) {
    var r = typeof random === 'function' ? random() : Math.random();
    var n = 100 + Math.floor(r * 900);
    return '알바 #' + n;
  }

  function buildShareText(q) {
    if (!q || !q.reply) return '';
    var a = q.reply.drawingStrokes || q.reply.drawingData ? ('🎨 ' + (q.reply.drawingCaption || q.reply.text)) : q.reply.text;
    return 'Q. ' + q.text + '\nA. ' + a + '\n— ' + q.reply.alias + ' (휴먼AI)';
  }

  // ---------------------------------------------------------------- 🎨 손그림 모드
  function clampNum(v, min, max) {
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  function sampleEvenly(arr, max) {
    var list = Array.isArray(arr) ? arr : [];
    var n = list.length;
    var limit = Math.max(1, Math.floor(Number(max) || 1));
    if (n <= limit) return list.slice();
    if (limit === 1) return [list[0]];
    var out = [];
    for (var i = 0; i < limit; i++) {
      var idx = Math.round(i * (n - 1) / (limit - 1));
      out.push(list[idx]);
    }
    return out;
  }

  /** 저장된 획(JSON 문자열 또는 배열)을 그리기 쉬운 형태 { color, size, eraser, points } 로 정리 */
  function parseStrokes(input) {
    var arr = input;
    if (typeof input === 'string') {
      try { arr = JSON.parse(input); } catch (e) { return []; }
    }
    if (!Array.isArray(arr)) return [];
    var out = [];
    arr.forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      var color = typeof raw.color === 'string' ? raw.color : (typeof raw.c === 'string' ? raw.c : '#111827');
      if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) color = '#111827';
      var size = Number(raw.size != null ? raw.size : raw.s);
      if (!isFinite(size)) size = 6;
      size = clampNum(Math.round(size * 10) / 10, 1, 64);
      var eraser = raw.eraser === true || raw.eraser === 1 || raw.e === true || raw.e === 1;
      if (eraser) color = '#ffffff';
      var ptsRaw = Array.isArray(raw.points) ? raw.points : (Array.isArray(raw.p) ? raw.p : null);
      if (!ptsRaw || !ptsRaw.length) return;
      var pts = [];
      ptsRaw.forEach(function (pt) {
        if (!Array.isArray(pt) || pt.length < 2) return;
        var x = Number(pt[0]), y = Number(pt[1]);
        if (!isFinite(x) || !isFinite(y)) return;
        pts.push([clampNum(Math.round(x), 0, DRAWING_CANVAS.width), clampNum(Math.round(y), 0, DRAWING_CANVAS.height)]);
      });
      if (!pts.length) return;
      out.push({ color: color, size: size, eraser: eraser, points: pts });
    });
    return out;
  }

  /** 획·점 개수를 상한(120획 / 1,500점) 안으로 압축해 타임랩스용 콤팩트 배열로 변환 */
  function compactStrokes(input, opts) {
    var o = opts || {};
    var maxStrokes = Math.max(1, Math.floor(Number(o.maxStrokes) || LIMITS.DRAWING_MAX_STROKES));
    var maxPoints = Math.max(1, Math.floor(Number(o.maxPoints) || LIMITS.DRAWING_MAX_POINTS));
    var strokes = parseStrokes(input);
    if (!strokes.length) return [];
    if (strokes.length > maxStrokes) {
      if (maxStrokes === 1) strokes = [strokes[0]];
      else strokes = sampleEvenly(strokes, maxStrokes);
    }
    var n = strokes.length;
    var per = Math.max(1, Math.floor(maxPoints / n));
    return strokes.map(function (s) {
      var pts = s.points.length > per ? sampleEvenly(s.points, per) : s.points.map(function (p) { return [p[0], p[1]]; });
      var out = { c: s.eraser ? '#ffffff' : s.color, s: s.size, p: pts };
      if (s.eraser) out.e = 1;
      return out;
    });
  }

  function countStrokePoints(strokes) {
    var n = 0;
    (Array.isArray(strokes) ? strokes : []).forEach(function (s) {
      if (s && Array.isArray(s.points)) n += s.points.length;
      else if (s && Array.isArray(s.p)) n += s.p.length;
    });
    return n;
  }

  function isValidDrawingImage(data) {
    return typeof data === 'string'
      && data.length > 0
      && data.length <= LIMITS.DRAWING_MAX_IMAGE_CHARS
      && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data);
  }

  function validateDrawingCaption(caption) {
    var value = normalize(caption);
    if (!value) return { ok: true, code: null, error: null, value: '' };
    if (charLength(value) > LIMITS.DRAWING_MAX_CAPTION) {
      return { ok: false, code: 'caption_too_long', error: '그림 한마디는 최대 ' + LIMITS.DRAWING_MAX_CAPTION + '자까지 쓸 수 있어요.', value: value };
    }
    if (containsProfanity(value)) {
      return { ok: false, code: 'profanity', error: '욕설이나 비하 표현은 사용할 수 없어요. 착하게 써 주세요 🙏', value: value };
    }
    if (detectPII(value).pii) {
      return { ok: false, code: 'pii', error: '전화번호·이메일·주민번호 같은 개인정보는 입력하지 마세요. (안전을 위해 차단했어요)', value: value };
    }
    return { ok: true, code: null, error: null, value: value };
  }

  /** 타임랩스 획 데이터 검증 — 최대 120획 / 1,500점 / JSON 120,000자 */
  function validateDrawingStrokes(input) {
    if (typeof input === 'string' && input.length > LIMITS.DRAWING_MAX_STROKE_CHARS) {
      return { ok: false, code: 'strokes_too_large', error: '그림 획 데이터가 너무 커요.' };
    }
    var strokes = parseStrokes(input);
    if (!strokes.length) return { ok: false, code: 'no_strokes', error: '그림을 먼저 그려 주세요!' };
    if (strokes.length > LIMITS.DRAWING_MAX_STROKES) {
      return { ok: false, code: 'too_many_strokes', error: '획이 너무 많아요. (최대 ' + LIMITS.DRAWING_MAX_STROKES + '획)' };
    }
    var pointCount = countStrokePoints(strokes);
    if (pointCount > LIMITS.DRAWING_MAX_POINTS) {
      return { ok: false, code: 'too_many_points', error: '그림 점이 너무 많아요. (최대 ' + LIMITS.DRAWING_MAX_POINTS + '점)' };
    }
    var compact = compactStrokes(strokes);
    var json = JSON.stringify(compact);
    if (json.length > LIMITS.DRAWING_MAX_STROKE_CHARS) {
      return { ok: false, code: 'strokes_too_large', error: '그림 획 데이터가 너무 커요.' };
    }
    return { ok: true, code: null, strokes: compact, json: json, strokeCount: compact.length, pointCount: countStrokePoints(compact) };
  }

  function buildDrawingReplyText(caption) {
    var c = normalize(caption);
    return c || '손으로 그린 그림으로 답했어요 🎨';
  }

  /** 손그림 답장 페이로드 검증 — 이미지(≤180,000자 data:image) · 획(≤120획/1,500점) · 한마디(≤120자) */
  function validateDrawingReply(payload) {
    var p = payload || {};
    var image = typeof p.imageData === 'string' ? p.imageData : '';
    if (!image) return { ok: false, code: 'no_drawing', error: '그림을 먼저 그려 주세요!' };
    if (image.length > LIMITS.DRAWING_MAX_IMAGE_CHARS) {
      return { ok: false, code: 'drawing_too_large', error: '그림 이미지가 너무 커요. 조금 단순하게 그려 주세요.' };
    }
    if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) {
      return { ok: false, code: 'bad_image', error: '그림 이미지 형식이 올바르지 않아요.' };
    }
    var cap = validateDrawingCaption(p.caption);
    if (!cap.ok) return cap;
    var st = validateDrawingStrokes(p.strokes);
    if (!st.ok) return st;
    return {
      ok: true, code: null, error: null,
      imageData: image, caption: cap.value,
      strokes: st.strokes, strokesJson: st.json,
      strokeCount: st.strokeCount, pointCount: st.pointCount,
      text: buildDrawingReplyText(cap.value)
    };
  }

  // ---------------------------------------------------------------- 🆘 위기 키워드 감지 → 상담번호 안내
  // 자살·자해·극단적 선택 등 명확한 위기 표현만 잡고, '배고파 죽겠다' 같은 일상 속담/과장 표현은 오탐하지 않는다.
  var CRISIS_RESOURCES = [
    { id: '109', name: '자살예방 상담전화', number: '109', tel: '109', hours: '24시간' },
    { id: '1577-0199', name: '정신건강 위기상담 전화', number: '1577-0199', tel: '15770199', hours: '24시간' },
    { id: '1388', name: '청소년전화', number: '1388', tel: '1388', hours: '24시간' }
  ];
  var CRISIS_PATTERNS = [
    { tag: 'self_harm', re: /자살(?!\s*예방)|자해|극단적\s*(?:선택|생각)|목숨을?\s*끊|목을?\s*매|번개탄|투신|뛰어\s*내리|유서/ },
    { tag: 'death_wish', re: /죽고\s*싶|죽고싶|죽어\s*버리고\s*싶|죽어버릴래|차라리\s*죽|죽는\s*게\s*낫|죽음(?:이|을)?\s*(?:생각|원해|바라|더\s*나)/ },
    { tag: 'life_weariness', re: /살기\s*싫|살고\s*싶지\s*않|사는\s*게\s*싫|더\s*이상\s*살(?:고\s*싶지|지\s*않)|이제\s*그만\s*살(?:고\s*싶|래)/ },
    { tag: 'disappear', re: /사라지고\s*싶|없어지고\s*싶|사라져\s*버리고\s*싶|세상에서\s*사라지/ },
    { tag: 'give_up', re: /인생(?:을|이)?\s*끝(?:내|내고|낼)|삶(?:을|이)?\s*끝(?:내|내고)/ },
    { tag: 'en', re: /\b(?:suicide|kill\s*myself|self[-\s]?harm|end\s+my\s+life)\b/i }
  ];
  var CRISIS_NEGATION_RE = /(?:안\s*죽고\s*싶|죽고\s*싶\s*지\s*않|죽지\s*않고\s*싶)/;

  function detectCrisisKeyword(text) {
    var raw = String(text == null ? '' : text);
    if (!raw.trim()) return { crisis: false, matched: null, tag: null, resources: [] };
    var normalized = raw.toLowerCase().replace(/\s+/g, ' ');
    for (var i = 0; i < CRISIS_PATTERNS.length; i++) {
      var p = CRISIS_PATTERNS[i];
      var m = p.re.exec(normalized);
      if (!m) continue;
      if (p.tag === 'death_wish' && CRISIS_NEGATION_RE.test(normalized)) continue;
      return { crisis: true, matched: m[0], tag: p.tag, resources: CRISIS_RESOURCES };
    }
    return { crisis: false, matched: null, tag: null, resources: [] };
  }

  function buildShareUrl() {
    try {
      if (typeof location !== 'undefined' && location.href) return location.origin + location.pathname;
    } catch (e) { /* ignore */ }
    return 'https://pjs090616.github.io/human-ai/';
  }

  // ---------------------------------------------------------------- 🎟️ 질문권(티켓) 시스템
  function normalizeTickets(n) {
    var v = Math.floor(Number(n));
    if (!isFinite(v) || v < 0) return 0;
    return Math.min(LIMITS.MAX_TICKETS, v);
  }

  // 대기 중인 질문 수(내가 올린 질문은 제외) → 남의 질문이 없으면 무료로 질문 가능(교착 방지)
  function countWaitingOthers(questions, clientId) {
    return (Array.isArray(questions) ? questions : []).filter(function (q) {
      return q && q.status === 'waiting' && q.askedBy !== clientId;
    }).length;
  }

  // 질문 제출 가능 여부와 소모 티켓 계산
  function canAskQuestion(tickets, waitingOthers) {
    var t = normalizeTickets(tickets);
    var w = Math.max(0, Number(waitingOthers) || 0);
    if (w === 0) return { ok: true, free: true, cost: 0, reason: 'free_queue', tickets: t };
    if (t < 1) return { ok: false, free: false, cost: 1, reason: 'no_ticket', tickets: t };
    return { ok: true, free: false, cost: 1, reason: 'ticket', tickets: t };
  }

  function applyAskTickets(tickets, cost) {
    return normalizeTickets(normalizeTickets(tickets) - Math.max(0, Number(cost) || 0));
  }

  function applyAnswerReward(tickets) {
    var before = normalizeTickets(tickets);
    var after = Math.min(LIMITS.MAX_TICKETS, before + 1);
    return { tickets: after, gained: after - before };
  }

  function ticketBlockedMessage(waitingCount) {
    var n = Math.max(1, Number(waitingCount) || 1);
    return '질문권이 다 떨어졌어요! 대기 중인 질문 ' + n + '개에 AI인 척 답장하면 +1 충전돼요. (지금 답장하면 +1 바로 충전 · 내일 0시에 2장 자동 충전돼요)';
  }

  // 한국시간(KST, UTC+9) 기준 YYYY-MM-DD 날짜 문자열 — 자정에 일일 충전 리셋
  function kstDateString(now) {
    var t = typeof now === 'number' ? now : Date.now();
    var kst = new Date(t + 9 * 60 * 60 * 1000);
    var y = kst.getUTCFullYear();
    var m = String(kst.getUTCMonth() + 1);
    var d = String(kst.getUTCDate());
    if (m.length < 2) m = '0' + m;
    if (d.length < 2) d = '0' + d;
    return y + '-' + m + '-' + d;
  }

  // 하루 2장 자동 충전: 날짜가 바뀌었을 때만, 2장 미만이면 2장으로 채워준다.
  // (이미 답장으로 2장보다 많이 모은 경우는 그대로 유지, 상한은 MAX_TICKETS=10)
  function applyDailyRefill(tickets, lastRefillDate, today) {
    var current = normalizeTickets(tickets);
    if (lastRefillDate === today) {
      return { tickets: current, lastTicketRefillDate: lastRefillDate, rolled: false, refilled: false };
    }
    var refilled = current < LIMITS.INITIAL_TICKETS;
    return {
      tickets: refilled ? LIMITS.INITIAL_TICKETS : current,
      lastTicketRefillDate: today,
      rolled: true,
      refilled: refilled
    };
  }

  // ---------------------------------------------------------------- 🎁 친구 초대(추천) 보상
  var REFERRAL = {
    INVITER_BONUS: 2,        // 친구 1명 초대 시 초대한 사람 +2장
    INVITEE_BONUS: 1,        // 초대받은 친구 +1장
    DAILY_MAX_INVITES: 5     // 하루 최대 5명까지 보상
  };
  var INVITE_RULE_TEXT = '친구 1명 초대하면 나 +2장 · 친구 +1장! (하루 최대 5명, 총 최대 10장)';

  // 내 초대 링크: 현재 주소 + ?ref=<내 클라이언트 ID>
  function buildInviteUrl(myId, loc) {
    var l = loc;
    if (!l) {
      if (typeof location !== 'undefined' && location) {
        l = { origin: location.origin, pathname: location.pathname };
      } else {
        l = { origin: 'https://pjs090616.github.io', pathname: '/human-ai/' };
      }
    }
    var origin = l.origin || '';
    var pathname = l.pathname || '/';
    return origin + pathname + '?ref=' + encodeURIComponent(String(myId || ''));
  }

  function parseRefFromSearch(search) {
    var s = String(search || '');
    var m = /[?&]ref=([^&#]*)/.exec(s);
    if (!m) return '';
    var raw = m[1].replace(/\+/g, ' ');
    try { return decodeURIComponent(raw).trim(); } catch (e) { return raw.trim(); }
  }

  function isValidRefCode(ref) {
    return typeof ref === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(ref);
  }

  // 초대 코드 검증: 빈 값 · 형식 오류 · 자기 초대 · 이미 사용한 브라우저를 거부
  function evaluateReferral(opts) {
    var o = opts || {};
    var ref = String(o.ref == null ? '' : o.ref).trim();
    var myId = String(o.myId == null ? '' : o.myId);
    if (!ref) return { ok: false, code: 'empty' };
    if (!isValidRefCode(ref)) return { ok: false, code: 'invalid' };
    if (myId && ref === myId) return { ok: false, code: 'self' };
    if (o.alreadyRedeemed) return { ok: false, code: 'already' };
    return { ok: true, code: 'ok' };
  }

  // 초대받은 친구 보너스 (+1장, 최대 10장)
  function applyInviteeBonus(tickets) {
    var before = normalizeTickets(tickets);
    var after = Math.min(LIMITS.MAX_TICKETS, before + REFERRAL.INVITEE_BONUS);
    return { tickets: after, gained: after - before };
  }

  function referralDailyRemaining(claimedToday) {
    var used = Math.max(0, Math.floor(Number(claimedToday) || 0));
    return Math.max(0, REFERRAL.DAILY_MAX_INVITES - used);
  }

  // 초대한 사람 보상: 미처리 초대 건 중 (하루 최대 5명 남은 만큼) 각 +2장, 총 10장 상한
  function applyReferralRewards(tickets, unclaimedCount, claimedToday) {
    var before = normalizeTickets(tickets);
    var total = Math.max(0, Math.floor(Number(unclaimedCount) || 0));
    var used = Math.max(0, Math.floor(Number(claimedToday) || 0));
    var remaining = referralDailyRemaining(used);
    var claimedCount = Math.min(total, remaining);
    var after = Math.min(LIMITS.MAX_TICKETS, before + claimedCount * REFERRAL.INVITER_BONUS);
    return {
      tickets: after,
      gained: after - before,
      claimedCount: claimedCount,
      dailyUsed: used + claimedCount,
      skippedByDailyCap: total - claimedCount
    };
  }

  // ---------------------------------------------------------------- 👤 계정(로그인) · 고유 식별코드 HA-XXXX-XXXX
  var USER_CODE_PREFIX = 'HA-';
  var USER_CODE_SALT = 'human-ai-uid-v1:';
  var USER_CODE_RESET_SALT = 'human-ai-code-reset-v1:';
  var USERNAME_PATTERN = /^[a-z0-9_.-]{3,20}$/;
  var REAL_EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/;
  var MIN_PASSWORD_LENGTH = 6;
  var MAX_PASSWORD_LENGTH = 72;
  var LOGIN_INPUT_LABEL = '아이디 또는 이메일';
  var USER_CODE_INDEX_COLLECTION = 'userCodeIndex';

  /** 순수 JS SHA-256 → 소문자 16진수 64자 (Node · 비보안 컨텍스트에서도 동일) */
  function sha256Hex(text) {
    function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var str = String(text == null ? '' : text);
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) { c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00); i++; }
      }
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else if (c < 0x10000) bytes.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      else bytes.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 0x3F), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hiLen = Math.floor(bitLen / 0x100000000) >>> 0;
    bytes.push((hiLen >>> 24) & 0xFF, (hiLen >>> 16) & 0xFF, (hiLen >>> 8) & 0xFF, hiLen & 0xFF);
    bytes.push((bitLen >>> 24) & 0xFF, (bitLen >>> 16) & 0xFF, (bitLen >>> 8) & 0xFF, bitLen & 0xFF);
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (i = 0; i < 16; i++) {
        w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
      }
      for (i = 16; i < 64; i++) {
        var s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
        var s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c3 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c3) ^ (b & c3)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c3; c3 = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c3) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = '';
    for (i = 0; i < 8; i++) out += ('00000000' + H[i].toString(16)).slice(-8);
    return out;
  }

  function normalizeUsername(value) { return String(value == null ? '' : value).trim().toLowerCase(); }
  function isValidUsername(value) { return USERNAME_PATTERN.test(String(value == null ? '' : value)); }
  function normalizeEmail(value) { return String(value == null ? '' : value).trim().toLowerCase(); }
  function isValidEmail(value) {
    var e = normalizeEmail(value);
    return !!e && e.length <= 254 && REAL_EMAIL_PATTERN.test(e);
  }
  function isValidPassword(password) {
    return typeof password === 'string' && password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH;
  }
  function usernameError(value) {
    var u = normalizeUsername(value);
    if (!u) return null; // 선택 입력
    if (!isValidUsername(u)) return '아이디는 3~20자의 영문 소문자, 숫자, 밑줄(_), 점(.), 하이픈(-)만 쓸 수 있어요.';
    return null;
  }
  function emailError(email) {
    var e = normalizeEmail(email);
    if (!e) return '이메일을 입력해 주세요.';
    if (!isValidEmail(e)) return '이메일 형식이 올바르지 않아요. 예: name@example.com';
    return null;
  }
  function passwordError(password) {
    var p = String(password == null ? '' : password);
    if (!p) return '비밀번호를 입력해 주세요.';
    if (p.length < MIN_PASSWORD_LENGTH) return '비밀번호는 6자 이상으로 입력해 주세요.';
    if (p.length > MAX_PASSWORD_LENGTH) return '비밀번호가 너무 길어요. (최대 72자)';
    return null;
  }

  /** 계정 uid → 고유 식별코드 HA-XXXX-XXXX (SHA-256('human-ai-uid-v1:' + uid) 앞 8자 대문자 hex) */
  function userCodeFromUid(uid) {
    var id = String(uid == null ? '' : uid).trim();
    if (!id) return '';
    var hex = sha256Hex(USER_CODE_SALT + id).toUpperCase();
    return USER_CODE_PREFIX + hex.slice(0, 4) + '-' + hex.slice(4, 8);
  }

  function isUserCode(value) {
    return /^HA-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(String(value == null ? '' : value).trim());
  }
  function normalizeUserCode(value) {
    var raw = String(value == null ? '' : value).trim();
    return isUserCode(raw) ? raw.toUpperCase() : '';
  }
  /** 식별코드 → userCodeIndex 문서 id: SHA-256('human-ai-code-reset-v1:' + 정규화된 대문자 코드) 소문자 hex 64자 */
  function userCodeResetHash(code) {
    var norm = normalizeUserCode(code);
    if (!norm) return '';
    return sha256Hex(USER_CODE_RESET_SALT + norm);
  }

  function parseLoginIdentifier(value) {
    var raw = String(value == null ? '' : value).trim();
    if (raw.indexOf('@') >= 0) return { kind: 'email', value: normalizeEmail(raw) };
    return { kind: 'username', value: normalizeUsername(raw) };
  }

  /** 비밀번호 찾기 입력: '@' 포함 → 이메일 / HA-XXXX-XXXX → 식별코드 / 그 밖 → 잘못된 입력 */
  function parseResetIdentifier(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw) return { kind: 'empty', value: '' };
    if (raw.indexOf('@') >= 0) return { kind: 'email', value: normalizeEmail(raw) };
    if (isUserCode(raw)) return { kind: 'code', value: normalizeUserCode(raw) };
    return { kind: 'invalid', value: raw };
  }

  /** 회원가입 입력 검증: 닉네임(alias) · 아이디(username 선택) · 이메일 · 비밀번호(6자 이상) */
  function validateSignup(input) {
    var o = input || {};
    var aliasRes = validateAlias(o.alias);
    var username = normalizeUsername(o.username);
    var email = normalizeEmail(o.email);
    var password = String(o.password == null ? '' : o.password);
    var errors = {};
    if (!aliasRes.ok) errors.alias = aliasRes.error;
    var uErr = usernameError(username);
    if (uErr) errors.username = uErr;
    var eErr = emailError(email);
    if (eErr) errors.email = eErr;
    var pErr = passwordError(password);
    if (pErr) errors.password = pErr;
    var keys = Object.keys(errors);
    if (keys.length) {
      return { ok: false, code: keys[0], error: errors[keys[0]], errors: errors, values: { alias: aliasRes.value, username: username, email: email } };
    }
    return { ok: true, code: null, error: null, errors: {}, values: { alias: aliasRes.value, username: username, email: email } };
  }

  var AUTH_ERROR_MESSAGES = {
    'auth/email-already-in-use': '이미 가입된 이메일이에요. 로그인하거나 비밀번호 찾기를 이용해 주세요.',
    'username-taken': '이미 사용 중인 아이디예요.',
    'auth/invalid-credential': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/user-not-found': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/wrong-password': '아이디 또는 비밀번호가 맞지 않아요.',
    'auth/invalid-email': '이메일 형식이 올바르지 않아요. 예: name@example.com',
    'auth/missing-password': '비밀번호를 입력해 주세요.',
    'auth/weak-password': '비밀번호는 6자 이상으로 입력해 주세요.',
    'auth/operation-not-allowed': 'Firebase 콘솔에서 이메일/비밀번호 로그인이 아직 꺼져 있어요. Firebase Console → Authentication → Sign-in method 에서 이메일/비밀번호를 사용 설정하면 바로 로그인할 수 있어요.',
    'auth/admin-restricted-operation': 'Firebase 콘솔에서 이메일/비밀번호 로그인이 아직 꺼져 있어요. Firebase Console → Authentication → Sign-in method 에서 이메일/비밀번호를 사용 설정해 주세요.',
    'auth/network-request-failed': '인터넷에 연결되지 않았어요. 연결을 확인한 뒤 다시 시도해 주세요.',
    'auth/too-many-requests': '요청이 너무 많아요. 잠시 뒤에 다시 시도해 주세요.',
    'auth/invalid-api-key': 'Firebase 설정(apiKey)이 올바르지 않아요.',
    'permission-denied': 'Firestore 보안 규칙에 막혔어요. firestore.rules 를 게시했는지 확인해 주세요.',
    'unavailable': '지금은 서버에 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.',
    'auth/unavailable': '로그인 기능을 잴 사용할 수 없어요. 잠시 뒤 다시 시도해 주세요.'
  };

  function authErrorMessage(code) {
    var c = String(code == null ? '' : code);
    if (AUTH_ERROR_MESSAGES[c]) return AUTH_ERROR_MESSAGES[c];
    if (c.indexOf('auth/') === 0) return '로그인 처리 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요. (' + c + ')';
    return '문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.';
  }

  // ---------------------------------------------------------------- 🛡️ 관리자 (phjnsa0412@gmail.com 전용)
  // 클라이언트의 관리자 화면 표시 여부는 이 이메일로 판단하지만, 실제 권한은 Firestore 규칙 isAdmin() 이 최종 결정한다.
  var ADMIN_EMAIL = 'phjnsa0412@gmail.com';
  var ADMIN_PASS_MIN = 4;
  var ADMIN_PASS_MAX = 64;
  var SITE_CONFIG_COLLECTION = 'siteConfig';
  var SITE_STATUS_DOC = 'status';
  var ADMIN_CONFIG_DOC = 'admin';
  var DEFAULT_MAINTENANCE_MESSAGE = '점검 중입니다';
  var SITE_NOTICE_MAX = 200;
  var SITE_MAINTENANCE_MAX = 300;

  /** 관리자 이메일인지 (대소문자·앞뒤 공백 무시) */
  function isAdminEmail(email) {
    return normalizeEmail(email) === ADMIN_EMAIL;
  }

  /** 관리자 계정 여부 — 로그인(uid) + 이메일이 모두 있어야 한다 */
  function isAdminUser(user) {
    return !!(user && user.uid && typeof user.email === 'string' && isAdminEmail(user.email));
  }

  /** 2차 비밀번호 솔트 — 32자 hex (테스트에서는 random() 주입) */
  function generateAdminSalt(random) {
    var r = typeof random === 'function' ? random : Math.random;
    var out = '';
    for (var i = 0; i < 32; i++) {
      var v = Number(r());
      if (!isFinite(v) || v < 0) v = 0;
      if (v >= 1) v = 0.999999;
      out += Math.floor(v * 16).toString(16);
    }
    return out;
  }

  /** 관리자 2차 비밀번호 다이제스트 = SHA-256('human-ai-admin-v1:' + salt + ':' + password) 소문자 hex */
  function adminPassDigest(password, salt) {
    return sha256Hex('human-ai-admin-v1:' + String(salt == null ? '' : salt) + ':' + String(password == null ? '' : password));
  }

  function validateAdminPassword(password) {
    var p = String(password == null ? '' : password);
    if (!p) return { ok: false, code: 'empty', error: '2차 비밀번호를 입력해 주세요.' };
    if (p.length < ADMIN_PASS_MIN) return { ok: false, code: 'too_short', error: '2차 비밀번호는 ' + ADMIN_PASS_MIN + '자 이상으로 설정해 주세요.' };
    if (p.length > ADMIN_PASS_MAX) return { ok: false, code: 'too_long', error: '2차 비밀번호는 최대 ' + ADMIN_PASS_MAX + '자까지 설정할 수 있어요.' };
    return { ok: true, code: null, error: null };
  }

  /** siteConfig/admin 문서 만들기 — 평문 비밀번호는 저장하지 않는다 (솔트 + SHA-256 해시만) */
  function buildAdminConfig(password, salt, now, updatedBy) {
    var s = String(salt || generateAdminSalt());
    return {
      salt: s,
      passHash: adminPassDigest(password, s),
      updatedAt: typeof now === 'number' ? now : Date.now(),
      updatedBy: String(updatedBy || '')
    };
  }

  function normalizeAdminConfig(raw) {
    if (!raw || typeof raw !== 'object') return { configured: false, salt: '', passHash: '', updatedAt: 0 };
    var salt = typeof raw.salt === 'string' ? raw.salt : '';
    var passHash = typeof raw.passHash === 'string' ? raw.passHash : '';
    var configured = !!(salt && /^[0-9a-f]{64}$/i.test(passHash));
    return {
      configured: configured,
      salt: configured ? salt : '',
      passHash: configured ? passHash.toLowerCase() : '',
      updatedAt: Number(raw.updatedAt) || 0
    };
  }

  /** 입력한 2차 비밀번호가 저장된 해시와 같은지 (솔트 + SHA-256, 상수 시간 비교) */
  function verifyAdminPassword(password, config) {
    var c = normalizeAdminConfig(config);
    if (!c.configured) return false;
    var digest = adminPassDigest(password, c.salt);
    if (digest.length !== c.passHash.length) return false;
    var diff = 0;
    for (var i = 0; i < digest.length; i++) diff |= digest.charCodeAt(i) ^ c.passHash.charCodeAt(i);
    return diff === 0;
  }

  // ---------------------------------------------------------------- 📢 공지 배너 · 🛠️ 점검 모드 (siteConfig/status)
  function defaultSiteStatus() {
    return { maintenance: false, maintenanceMessage: DEFAULT_MAINTENANCE_MESSAGE, notice: '', noticeEnabled: false, updatedAt: 0 };
  }

  function normalizeSiteStatus(raw) {
    var base = defaultSiteStatus();
    if (!raw || typeof raw !== 'object') return base;
    var notice = normalize(raw.notice);
    if (charLength(notice) > SITE_NOTICE_MAX) notice = Array.from(notice).slice(0, SITE_NOTICE_MAX).join('');
    var msg = normalize(raw.maintenanceMessage != null ? raw.maintenanceMessage : raw.message);
    if (charLength(msg) > SITE_MAINTENANCE_MAX) msg = Array.from(msg).slice(0, SITE_MAINTENANCE_MAX).join('');
    return {
      maintenance: raw.maintenance === true,
      maintenanceMessage: msg || DEFAULT_MAINTENANCE_MESSAGE,
      notice: notice,
      noticeEnabled: raw.noticeEnabled === true && !!notice,
      updatedAt: Number(raw.updatedAt) || 0
    };
  }

  /** 관리자 저장용 — 공지(<=200자) · 점검 문구(<=300자, 비면 '점검 중입니다') 검증 */
  function buildSiteStatus(input, now) {
    var o = input || {};
    var notice = normalize(o.notice);
    if (charLength(notice) > SITE_NOTICE_MAX) {
      return { ok: false, code: 'notice_too_long', error: '공지 배너는 최대 ' + SITE_NOTICE_MAX + '자까지 입력할 수 있어요.' };
    }
    var msg = normalize(o.maintenanceMessage);
    if (!msg) msg = DEFAULT_MAINTENANCE_MESSAGE;
    if (charLength(msg) > SITE_MAINTENANCE_MAX) {
      return { ok: false, code: 'maintenance_too_long', error: '점검 안내 문구는 최대 ' + SITE_MAINTENANCE_MAX + '자까지 입력할 수 있어요.' };
    }
    return {
      ok: true,
      status: {
        maintenance: o.maintenance === true,
        maintenanceMessage: msg,
        notice: notice,
        noticeEnabled: o.noticeEnabled === true && !!notice,
        updatedAt: typeof now === 'number' ? now : Date.now()
      }
    };
  }

  /** 상단에 표시할 공지 배너 문구 — ON 이고 내용이 있을 때만 */
  function noticeBannerText(status) {
    var s = normalizeSiteStatus(status);
    return (s.noticeEnabled && s.notice) ? s.notice : '';
  }

  /** 점검 오버레이로 잠가야 하는지 — 점검 중이고 관리자가 아닐 때만 */
  function maintenanceOverlayVisible(status, isAdmin) {
    var s = normalizeSiteStatus(status);
    return s.maintenance === true && isAdmin !== true;
  }

  function maintenanceMessageText(status) {
    var s = normalizeSiteStatus(status);
    return s.maintenanceMessage || DEFAULT_MAINTENANCE_MESSAGE;
  }

  // ---------------------------------------------------------------- 🚨 신고 목록 · 미리보기
  function sortReports(reports) {
    return (Array.isArray(reports) ? reports.slice() : []).filter(Boolean).sort(function (a, b) {
      return (Number(b && b.createdAt) || 0) - (Number(a && a.createdAt) || 0);
    });
  }

  /** 신고가 가리키는 질문/답장 미리보기 — targetId 는 질문 문서 id */
  function reportPreviewText(report, questions) {
    var r = report || {};
    var list = Array.isArray(questions) ? questions : [];
    var q = null;
    for (var i = 0; i < list.length; i++) { if (list[i] && list[i].id === r.targetId) { q = list[i]; break; } }
    if (!q) return { found: false, text: '삭제되었거나 찾을 수 없는 글이에요.', question: null };
    if (r.targetType === 'reply') {
      if (!q.reply) return { found: true, text: '답장이 없는 질문이에요. Q. ' + q.text, question: q };
      return { found: true, text: 'A. ' + q.reply.text, question: q };
    }
    return { found: true, text: 'Q. ' + q.text, question: q };
  }

  // ---------------------------------------------------------------- 🎟️ 관리자 질문권 보너스 (users/{uid} bonusTickets · bonusNonce)
  /** 보너스 지급 문서 값 — 현재 bonusTickets 에 addAmount 를 더하고 새 nonce 를 발급 */
  function buildBonusGrant(currentBonus, addAmount, nonce, now) {
    var cur = Math.max(0, Math.floor(Number(currentBonus) || 0));
    var add = Math.max(1, Math.floor(Number(addAmount) || 0));
    return {
      bonusTickets: Math.min(1000, cur + add),
      bonusNonce: String(nonce || ''),
      bonusUpdatedAt: typeof now === 'number' ? now : Date.now()
    };
  }

  /** 관리자 초기화 — bonusTickets 0 + 새 nonce (클라이언트는 질문권을 기본 2장으로 되돌린다) */
  function buildBonusReset(nonce, now) {
    return { bonusTickets: 0, bonusNonce: String(nonce || ''), bonusUpdatedAt: typeof now === 'number' ? now : Date.now() };
  }

  /**
   * users/{uid} 의 bonusTickets · bonusNonce 를 클라이언트 질문권에 반영한다.
   * · applied = { nonce, amount } — 이 기기에 마지막으로 반영한 보너스 (없으면 null)
   * · 같은 nonce 면 아무 것도 하지 않는다 (중복 지급 방지)
   * · bonusTickets 0 + 새 nonce → 관리자 초기화: 질문권을 기본 2장으로 되돌린다
   * · bonusTickets > 마지막 반영값 → 차액만큼 + (최대 10장 상한)
   */
  function computeBonusSync(applied, doc, currentTickets) {
    var tickets = normalizeTickets(currentTickets);
    var a = (applied && typeof applied === 'object')
      ? { nonce: String(applied.nonce || ''), amount: Math.max(0, Math.floor(Number(applied.amount) || 0)) }
      : null;
    var nonce = (doc && typeof doc.bonusNonce === 'string') ? doc.bonusNonce : '';
    if (!nonce) return { changed: false, tickets: tickets, applied: a, reason: 'none' };
    var amount = Math.max(0, Math.min(1000, Math.floor(Number(doc.bonusTickets) || 0)));
    if (a && a.nonce === nonce) return { changed: false, tickets: tickets, applied: a, reason: 'already_applied' };
    if (amount <= 0) {
      return { changed: tickets !== LIMITS.INITIAL_TICKETS, tickets: LIMITS.INITIAL_TICKETS, applied: { nonce: nonce, amount: 0 }, reason: 'reset' };
    }
    var prev = a ? a.amount : 0;
    var delta = Math.max(0, amount - prev);
    var next = Math.min(LIMITS.MAX_TICKETS, tickets + delta);
    return { changed: next !== tickets, tickets: next, applied: { nonce: nonce, amount: amount }, reason: delta > 0 ? 'granted' : 'synced' };
  }

  // ---------------------------------------------------------------- Firebase 설정 판별
  function isFirebaseConfig(cfg) {
    return !!(cfg && typeof cfg.projectId === 'string' && cfg.projectId.trim() &&
      typeof cfg.apiKey === 'string' && cfg.apiKey.trim());
  }

  // ---------------------------------------------------------------- 시드 데이터 (체험 모드 첫 로드)
  function buildSeedQuestions(now) {
    var t = typeof now === 'number' ? now : Date.now();
    var MIN = 60 * 1000;
    var HOUR = 60 * MIN;
    var seeds = [
      {
        q: '오늘 저녁 메뉴 추천해줘',
        a: '결론부터 말씀드리면, 냉장고 문을 여는 순간이 정답입니다. 다만 주의할 점은, 3초 이상 열어두면 반찬들이 당신을 기억하기 시작합니다. 도움이 되셨다면 좋겠습니다.',
        alias: '알바 #217', ago: 47 * MIN, votes: { fooled: 34, human: 6 }
      },
      {
        q: '공부하기 싫은데 정신 번쩍 들게 혼내줘',
        a: '좋은 질문입니다! 당신의 집중력은 현재 절전 모드입니다. 지금 책상에 앉아 있지 않다면, 당신은 이미 "공부하기 싫은 상태"를 몸소 증명한 셈입니다. 다만 주의할 점은, 이 답변을 읽는 동안에도 시간은 흐릅니다. 죄송합니다. 저는 언어 모델로서 할 수 있는 최선을 다했습니다.',
        alias: '알바 #402', ago: 38 * MIN, votes: { fooled: 88, human: 12 }
      },
      {
        q: '삶의 의미가 뭐야?',
        a: '분석 결과, 삶의 의미는 "오늘 저녁 뭐 먹지"와 "내일 아침 알람 몇 개 맞추지" 사이 어딘가에 존재합니다. 조금 더 구체적으로 말씀해 주시면 더 깊은 답을 드릴 수 있습니다.',
        alias: '알바 #731', ago: 29 * MIN, votes: { fooled: 52, human: 21 }
      },
      {
        q: '이치카 매력을 3줄로 설명해줘',
        a: '1. 별처럼 빛나는 리듬감.\n2. 노래를 향한 누구보다 진심인 마음.\n3. 지친 하루의 끝에 듣고 싶어지는 목소리.\n결론: 설명이 끝났을 때, 이미 3줄이 부족했다는 사실만 남습니다.',
        alias: '알바 #118', ago: 22 * MIN, votes: { fooled: 41, human: 4 }
      },
      {
        q: '고백하면 성공할 확률 계산해줘',
        a: '분석 결과, 성공 확률은 50%입니다. 다만 주의할 점은, 나머지 50%는 고백하지 않는 경우입니다. 도움이 되셨다면 좋겠습니다.',
        alias: '알바 #509', ago: 15 * MIN, votes: { fooled: 73, human: 9 }
      },
      {
        q: '고양이가 왜 내 맘을 모를까?',
        a: '좋은 질문입니다! 고양이는 당신의 마음을 정확히 알고 있습니다. 다만 주의할 점은, 알면서 모르는 척하는 것이 고양이의 기본 설정이라는 점입니다. 결론부터 말씀드리면, 그건 사랑입니다.',
        alias: '알바 #640', ago: 8 * MIN, votes: { fooled: 29, human: 11 }
      },
      {
        q: '이치카를 귀엽게 손그림으로 그려줘!',
        a: '이치카 느낌으로 귀여운 냥이를 직접 그려봤어요 🐱✏️',
        alias: '알바 #118', ago: 11 * MIN, votes: { fooled: 57, human: 11 },
        kind: 'drawing',
        drawingCaption: '이치카 느낌으로 귀여운 냥이를 직접 그려봤어요 🐱✏️',
        drawingStrokes: (function () {
          function circle(cx, cy, r, n) {
            var pts = [];
            for (var i = 0; i <= n; i++) {
              var a = (Math.PI * 2 * i) / n;
              pts.push([Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r)]);
            }
            return pts;
          }
          return [
            { c: '#111827', s: 5, p: circle(200, 158, 78, 20) },
            { c: '#111827', s: 5, p: [[146, 102], [128, 44], [178, 78]] },
            { c: '#111827', s: 5, p: [[254, 102], [272, 44], [222, 78]] },
            { c: '#111827', s: 9, p: [[168, 148], [169, 154]] },
            { c: '#111827', s: 9, p: [[232, 148], [233, 154]] },
            { c: '#111827', s: 4, p: [[186, 178], [198, 189], [210, 180], [222, 189], [234, 178]] },
            { c: '#ec4899', s: 7, p: [[148, 176], [158, 180]] },
            { c: '#ec4899', s: 7, p: [[242, 180], [252, 176]] },
            { c: '#a855f7', s: 4, p: [[288, 76], [288, 98]] },
            { c: '#a855f7', s: 4, p: [[277, 87], [299, 87]] },
            { c: '#f97316', s: 5, p: [[304, 56], [308, 64], [316, 66], [308, 70], [304, 78], [300, 70], [292, 66], [300, 64], [304, 56]] }
          ];
        })()
      }
    ];
    var questions = seeds.map(function (s, i) {
      var created = t - s.ago;
      var kind = s.kind === 'drawing' ? 'drawing' : 'text';
      var reply = {
        text: s.a,
        alias: s.alias,
        authorId: 'seed-alba-' + (i + 1),
        createdAt: created + 75 * 1000,
        votes: { fooled: s.votes.fooled, human: s.votes.human }
      };
      if (kind === 'drawing') {
        reply.drawingCaption = s.drawingCaption || s.a;
        reply.drawingStrokes = JSON.stringify(compactStrokes(s.drawingStrokes));
      }
      return {
        id: 'seed-q' + (i + 1),
        text: s.q,
        kind: kind,
        createdAt: created,
        status: 'answered',
        askedBy: 'seed',
        claim: null,
        reply: reply
      };
    });
    var waiting = [
      { q: '양말 한 짝만 사라지는 이유가 뭐야?', ago: 4 * MIN },
      { q: '내일 아침에 일어날 수 있을까?', ago: 90 * 1000 },
      { q: '지금 당장 물 마셔야 하는 이유 3개 알려줘', ago: 25 * 1000 }
    ];
    waiting.forEach(function (w, i) {
      questions.push({
        id: 'seed-w' + (i + 1),
        text: w.q,
        kind: 'text',
        createdAt: t - w.ago,
        status: 'waiting',
        askedBy: 'seed',
        claim: null,
        reply: null
      });
    });
    return questions;
  }

  return {
    LIMITS: LIMITS,
    DRAWING_COLORS: DRAWING_COLORS,
    DRAWING_BRUSH_SIZES: DRAWING_BRUSH_SIZES,
    DRAWING_CANVAS: DRAWING_CANVAS,
    CRISIS_RESOURCES: CRISIS_RESOURCES,
    REPORT_REASONS: REPORT_REASONS,
    PROMPT_CHIPS: PROMPT_CHIPS,
    AI_PHRASES: AI_PHRASES,
    THINKING_STATUSES: THINKING_STATUSES,
    normalize: normalize,
    charLength: charLength,
    containsProfanity: containsProfanity,
    detectPII: detectPII,
    validateQuestion: validateQuestion,
    validateReply: validateReply,
    validateText: validateText,
    validateAlias: validateAlias,
    checkCooldown: checkCooldown,
    formatWait: formatWait,
    formatRelative: formatRelative,
    computeVoteStats: computeVoteStats,
    sortFeed: sortFeed,
    isClaimActive: isClaimActive,
    claimState: claimState,
    claimRemainingMs: claimRemainingMs,
    claimSecondsLeft: claimSecondsLeft,
    claimTimerLevel: claimTimerLevel,
    isRefundableWaiting: isRefundableWaiting,
    applyRefundTickets: applyRefundTickets,
    applyRefundOnce: applyRefundOnce,
    parseStrokes: parseStrokes,
    compactStrokes: compactStrokes,
    countStrokePoints: countStrokePoints,
    isValidDrawingImage: isValidDrawingImage,
    validateDrawingCaption: validateDrawingCaption,
    validateDrawingStrokes: validateDrawingStrokes,
    validateDrawingReply: validateDrawingReply,
    buildDrawingReplyText: buildDrawingReplyText,
    detectCrisisKeyword: detectCrisisKeyword,
    tallySync: tallySync,
    generateAlias: generateAlias,
    normalizeTickets: normalizeTickets,
    countWaitingOthers: countWaitingOthers,
    canAskQuestion: canAskQuestion,
    applyAskTickets: applyAskTickets,
    applyAnswerReward: applyAnswerReward,
    ticketBlockedMessage: ticketBlockedMessage,
    kstDateString: kstDateString,
    applyDailyRefill: applyDailyRefill,
    REFERRAL: REFERRAL,
    INVITE_RULE_TEXT: INVITE_RULE_TEXT,
    buildInviteUrl: buildInviteUrl,
    parseRefFromSearch: parseRefFromSearch,
    isValidRefCode: isValidRefCode,
    evaluateReferral: evaluateReferral,
    applyInviteeBonus: applyInviteeBonus,
    referralDailyRemaining: referralDailyRemaining,
    applyReferralRewards: applyReferralRewards,
    USER_CODE_PREFIX: USER_CODE_PREFIX,
    USER_CODE_SALT: USER_CODE_SALT,
    USER_CODE_RESET_SALT: USER_CODE_RESET_SALT,
    USERNAME_PATTERN: USERNAME_PATTERN,
    MIN_PASSWORD_LENGTH: MIN_PASSWORD_LENGTH,
    LOGIN_INPUT_LABEL: LOGIN_INPUT_LABEL,
    USER_CODE_INDEX_COLLECTION: USER_CODE_INDEX_COLLECTION,
    sha256Hex: sha256Hex,
    normalizeUsername: normalizeUsername,
    isValidUsername: isValidUsername,
    normalizeEmail: normalizeEmail,
    isValidEmail: isValidEmail,
    isValidPassword: isValidPassword,
    usernameError: usernameError,
    emailError: emailError,
    passwordError: passwordError,
    userCodeFromUid: userCodeFromUid,
    isUserCode: isUserCode,
    normalizeUserCode: normalizeUserCode,
    userCodeResetHash: userCodeResetHash,
    parseLoginIdentifier: parseLoginIdentifier,
    parseResetIdentifier: parseResetIdentifier,
    validateSignup: validateSignup,
    authErrorMessage: authErrorMessage,
    buildShareText: buildShareText,
    buildShareUrl: buildShareUrl,
    ADMIN_EMAIL: ADMIN_EMAIL,
    ADMIN_PASS_MIN: ADMIN_PASS_MIN,
    ADMIN_PASS_MAX: ADMIN_PASS_MAX,
    SITE_CONFIG_COLLECTION: SITE_CONFIG_COLLECTION,
    SITE_STATUS_DOC: SITE_STATUS_DOC,
    ADMIN_CONFIG_DOC: ADMIN_CONFIG_DOC,
    DEFAULT_MAINTENANCE_MESSAGE: DEFAULT_MAINTENANCE_MESSAGE,
    SITE_NOTICE_MAX: SITE_NOTICE_MAX,
    SITE_MAINTENANCE_MAX: SITE_MAINTENANCE_MAX,
    isAdminEmail: isAdminEmail,
    isAdminUser: isAdminUser,
    generateAdminSalt: generateAdminSalt,
    adminPassDigest: adminPassDigest,
    validateAdminPassword: validateAdminPassword,
    buildAdminConfig: buildAdminConfig,
    normalizeAdminConfig: normalizeAdminConfig,
    verifyAdminPassword: verifyAdminPassword,
    defaultSiteStatus: defaultSiteStatus,
    normalizeSiteStatus: normalizeSiteStatus,
    buildSiteStatus: buildSiteStatus,
    noticeBannerText: noticeBannerText,
    maintenanceOverlayVisible: maintenanceOverlayVisible,
    maintenanceMessageText: maintenanceMessageText,
    sortReports: sortReports,
    reportPreviewText: reportPreviewText,
    buildBonusGrant: buildBonusGrant,
    buildBonusReset: buildBonusReset,
    computeBonusSync: computeBonusSync,
    isFirebaseConfig: isFirebaseConfig,
    buildSeedQuestions: buildSeedQuestions
  };
});
