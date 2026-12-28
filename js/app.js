/*
 * 휴먼AI — 앱 UI/상태 글루 (DOM 렌더링 · 이벤트 · 타자기 스트리밍 · 티켓 UI)
 * 저장소는 js/store.js(체험 모드) 또는 js/cloud.js(실시간 Firebase 모드) 중 자동 선택.
 */
(function () {
  'use strict';

  var Logic = window.HumanAILogic;
  var Shared = window.HumanAIStore.Shared;

  var store = null;
  var state = { questions: [], myVotes: {}, cooldowns: {}, alias: '', tickets: 2, reports: [], referrals: [], invitedCount: 0, redeemedRef: '', mode: 'demo', status: null, bonus: null };
  var clientId = '';
  var currentView = 'chat';
  var sortMode = 'latest';
  var pendingRef = '';
  var referralBusy = false;
  var lastReferralPoll = 0;
  var referralPermissionIssue = false;
  var authMode = 'login';
  var authBusy = false;
  var lastAuthSig = null;

  // 현재 유효 사용자 ID (로그인했으면 계정 uid, 아니면 탭 익명 ID)
  function myId() { return Shared.getEffectiveId(); }

  var renderedReplies = new Set(); // "qid:createdAt" — 이미 표시(또는 스트리밍)한 답장
  var drafts = {};                 // 대기실 답장 초안 (qid → text)
  var aliasEditing = false;
  var aliasError = '';
  var reportTarget = null;
  var reportReason = null;
  var toastTimer = null;
  var freeNoteTimer = null;
  var cooldownTimer = null;
  var lastTickets = null;

  // 🎨 손그림 모드 · ⏳대기 취소 환불 · 🆘 위기 안내 · ⏱️ 60초 타이머 상태
  var askKind = 'text';                 // 'text' | 'drawing' (질문 모드)
  var crisisCards = [];                 // 이번 세션에서 보여준 위기 지원 카드
  var drawingEditors = {};              // qid -> { strokes, color, size, eraser, caption }
  var drawingDrag = null;               // 현재 그리는 중인 획
  var drawingSrcCache = {};             // drawingStrokes JSON -> 미리보기 data URL (시드 그림용)
  var expiredClaimKeys = {};            // 이미 만료 알림을 띄운 점유
  var timelapseState = null;            // { qid, strokes, totalPoints, startedAt, duration, timer }

  // 🛡️ 관리자 패널 상태
  var adminTab = 'reports';
  var adminUnlocked = false;
  var adminConfig = null;     // { configured, salt, passHash, updatedAt }
  var adminReports = null;    // array | null
  var adminUsers = null;      // array | null
  var adminError = '';        // 규칙 미게시 등 안내
  var adminPassError = '';
  var adminBusy = false;
  var adminNoticeDraft = null; // { text, enabled }
  var adminMaintDraft = null;  // { maintenance, message }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'style') node.setAttribute('style', v);
        else if (k.indexOf('data-') === 0 || k.indexOf('aria-') === 0) node.setAttribute(k, v);
        else if (k === 'disabled') { if (v) node.disabled = true; }
        else node.setAttribute(k, v);
      });
    }
    if (children != null) {
      (Array.isArray(children) ? children : [children]).forEach(function (c) {
        if (c == null || c === false) return;
        if (typeof c === 'string' || typeof c === 'number') node.appendChild(document.createTextNode(String(c)));
        else node.appendChild(c);
      });
    }
    return node;
  }

  // ──────────────────────────────────────────────── 토스트
  function showToast(msg) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2800);
  }

  // ──────────────────────────────────────────────── 테마
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }
  function applyTheme(theme) {
    var t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(Shared.KEYS.THEME, t); } catch (e) { /* ignore */ }
    var btn = $('#themeToggle');
    if (btn) {
      btn.textContent = t === 'dark' ? '☀️' : '🌙';
      btn.setAttribute('aria-pressed', t === 'light' ? 'true' : 'false');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0a0c12' : '#ffffff');
  }

  // ──────────────────────────────────────────────── 공용 UI 조각
  function buildVoteRow(q, opts) {
    opts = opts || {};
    var stats = Logic.computeVoteStats(q.reply && q.reply.votes);
    var myVote = (state.myVotes && state.myVotes[q.id]) || null;
    var row = el('div', { class: 'vote-row', 'data-qid': q.id });

    var buttons = el('div', { class: 'vote-buttons' });
    var bFooled = el('button', {
      class: 'vote-btn' + (myVote === 'fooled' ? ' is-mine' : ''), type: 'button',
      'data-action': 'vote', 'data-type': 'fooled', 'data-qid': q.id,
      'aria-pressed': myVote === 'fooled' ? 'true' : 'false'
    }, ['속았다 🤖 ', el('b', { text: String(stats.fooled) })]);
    var bHuman = el('button', {
      class: 'vote-btn' + (myVote === 'human' ? ' is-mine' : ''), type: 'button',
      'data-action': 'vote', 'data-type': 'human', 'data-qid': q.id,
      'aria-pressed': myVote === 'human' ? 'true' : 'false'
    }, ['사람 같다 🧑 ', el('b', { text: String(stats.human) })]);
    buttons.appendChild(bFooled);
    buttons.appendChild(bHuman);
    row.appendChild(buttons);

    var bar = el('div', { class: 'vote-bar', role: 'img', 'aria-label': '속았다 ' + stats.fooledPct + '%, 사람 같다 ' + stats.humanPct + '%' });
    bar.appendChild(el('span', { class: 'fooled-fill', style: 'width:' + stats.fooledPct + '%' }));
    bar.appendChild(el('span', { class: 'human-fill', style: 'width:' + stats.humanPct + '%' }));
    row.appendChild(bar);

    var meta = stats.total
      ? ('속은 비율 ' + stats.fooledPct + '% · ' + stats.total + '표' + (myVote ? (' · 내 투표: ' + (myVote === 'fooled' ? '속았다 🤖' : '사람 같다 🧑')) : ''))
      : '아직 투표가 없어요 — 첫 투표를 남겨보세요!';
    row.appendChild(el('div', { class: 'vote-meta', text: meta }));

    var actions = el('div', { class: 'msg-actions' });
    actions.appendChild(el('button', { class: 'link-btn', type: 'button', 'data-action': 'share', 'data-qid': q.id }, '📋 공유 복사'));
    actions.appendChild(el('button', { class: 'link-btn is-danger', type: 'button', 'data-action': 'report', 'data-target': 'reply', 'data-qid': q.id }, '🚨 신고'));
    row.appendChild(actions);
    if (opts.hidden) row.hidden = true;
    return row;
  }

  // 🛡️ 관리자에게만 보이는 인라인 삭제 버튼 (피드 · 대기실 · 관리자 패널)
  function adminDeleteBtn(qid, from) {
    if (!Logic.isAdminUser(state.user)) return null;
    return el('button', {
      class: 'link-btn is-danger admin-del-btn', type: 'button',
      'data-action': 'admin-delete-question', 'data-qid': qid, 'data-from': from || 'panel'
    }, '🛡️ 삭제');
  }

  // ──────────────────────────────────────────────── 🎨 손그림 · 타임랩스 도우미
  function isDrawingQuestion(q) {
    return !!(q && (q.kind === 'drawing' || (q.reply && (q.reply.drawingData || q.reply.drawingStrokes))));
  }

  // 획을 캔버스에 그린다 (scale = 캔버스 픽셀 / 논리 400px, maxPoints 로 타임랩스 부분 재생)
  function paintStrokes(ctx, strokesInput, scale, opts) {
    var o = opts || {};
    var strokes = Array.isArray(strokesInput) ? strokesInput : Logic.parseStrokes(strokesInput);
    var w = ctx.canvas.width, h = ctx.canvas.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    var maxPoints = o.maxPoints != null ? o.maxPoints : Infinity;
    var drawn = 0;
    for (var i = 0; i < strokes.length; i++) {
      if (drawn >= maxPoints) break;
      var s = strokes[i];
      var color = s.eraser ? '#ffffff' : (s.color || '#111827');
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = Math.max(1, (Number(s.size) || 6) * scale);
      var pts = s.points || [];
      var take = Math.min(pts.length, maxPoints - drawn);
      if (take <= 0) break;
      if (pts.length === 1 || take === 1) {
        var p0 = pts[0];
        ctx.beginPath();
        ctx.arc(p0[0] * scale, p0[1] * scale, Math.max(1, ctx.lineWidth / 2), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0][0] * scale, pts[0][1] * scale);
        for (var j = 1; j < take; j++) ctx.lineTo(pts[j][0] * scale, pts[j][1] * scale);
        ctx.stroke();
      }
      drawn += take;
    }
  }

  // 그림이 획 데이터만 있을 때(시드 샘플 등) 캔버스로 그려 data URL 로 변환해 캐시
  function resolveDrawingSrc(reply) {
    if (!reply) return '';
    if (typeof reply.drawingData === 'string' && reply.drawingData) return reply.drawingData;
    if (!reply.drawingStrokes) return '';
    var key = reply.drawingStrokes;
    if (drawingSrcCache[key]) return drawingSrcCache[key];
    try {
      var c = document.createElement('canvas');
      c.width = 800; c.height = 600;
      var ctx = c.getContext('2d');
      paintStrokes(ctx, key, 800 / Logic.DRAWING_CANVAS.width, {});
      var url = c.toDataURL('image/png');
      drawingSrcCache[key] = url;
      return url;
    } catch (e) { return ''; }
  }

  // 편집한 획을 Firestore 한도(≤180,000자) 안의 data URL 로 내보낸다 (webp → jpeg → 작은 png 순서로 재시도)
  function exportDrawingImage(strokes) {
    var sizes = [[800, 600], [600, 450]];
    var attempts = [['image/webp', 0.78], ['image/webp', 0.6], ['image/jpeg', 0.75], ['image/jpeg', 0.55]];
    for (var si = 0; si < sizes.length; si++) {
      var w = sizes[si][0], h = sizes[si][1];
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      var ctx = c.getContext('2d');
      paintStrokes(ctx, strokes, w / Logic.DRAWING_CANVAS.width, {});
      for (var ti = 0; ti < attempts.length; ti++) {
        var mime = attempts[ti][0], q = attempts[ti][1];
        var url = '';
        try { url = c.toDataURL(mime, q); } catch (e) { url = ''; }
        if (!url) continue;
        if (mime === 'image/webp' && url.indexOf('data:image/webp') !== 0) continue;
        if (mime === 'image/jpeg' && url.indexOf('data:image/jpeg') !== 0) continue;
        if (url.length <= Logic.LIMITS.DRAWING_MAX_IMAGE_CHARS) return url;
      }
    }
    var c2 = document.createElement('canvas');
    c2.width = 400; c2.height = 300;
    paintStrokes(c2.getContext('2d'), strokes, 1, {});
    return c2.toDataURL('image/png');
  }

  function paintCanvasNow(canvas, strokes) {
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var scale = canvas.width / Logic.DRAWING_CANVAS.width;
    paintStrokes(ctx, strokes, scale, {});
  }

  // ──────────────────────────────────────────────── 타자기 스트리밍
  function streamInto(elText, text, onDone) {
    var chars = Array.from(String(text));
    elText.textContent = '';
    elText.classList.add('streaming');
    var tickMs = 30;
    var duration = 900;
    var perTick = Math.max(1, Math.ceil(chars.length / (duration / tickMs)));
    var i = 0;
    var timer = setInterval(function () {
      i = Math.min(chars.length, i + perTick);
      elText.textContent = chars.slice(0, i).join('');
      if (i >= chars.length) {
        clearInterval(timer);
        elText.classList.remove('streaming');
        elText.classList.add('stream-finished');
        if (onDone) onDone();
      }
    }, tickMs);
  }

  // ──────────────────────────────────────────────── 헤더 · 티켓 UI
  function bumpTicketBadge() {
    var badge = $('#ticketBadge');
    if (!badge) return;
    badge.classList.remove('is-bump');
    void badge.offsetWidth;
    badge.classList.add('is-bump');
  }

  function waitingOthersCount() {
    return Logic.countWaitingOthers(state.questions, myId());
  }

  function renderTickets() {
    var tickets = Logic.normalizeTickets(state.tickets);
    var badge = $('#ticketBadge');
    if (badge) {
      badge.textContent = '🎟️ 질문권 ' + tickets;
      badge.classList.toggle('is-zero', tickets === 0);
      badge.setAttribute('data-tickets', String(tickets));
    }
    var waitingOthers = waitingOthersCount();
    var banner = $('#ticketBanner');
    var bannerText = $('#ticketBannerText');
    var noTicketBlocked = tickets === 0 && waitingOthers > 0;
    if (banner && bannerText) {
      if (noTicketBlocked) {
        bannerText.textContent = Logic.ticketBlockedMessage(waitingOthers);
        banner.hidden = false;
      } else {
        banner.hidden = true;
        bannerText.textContent = '';
      }
    }
    var input = $('#questionInput');
    if (input) {
      if (noTicketBlocked) input.placeholder = '질문권이 없어요 — 답장하고 충전하면 다시 질문할 수 있어요!';
      else input.placeholder = askKind === 'drawing'
        ? '그림으로 그려줬으면 하는 걸 적어 주세요... (예: 이치카를 귀엽게!)'
        : '휴먼AI에게 무엇이든 물어보세요...';
    }
    var waitBadge = $('#waitBadge');
    if (waitBadge) {
      var waitingAll = state.questions.filter(function (q) { return q.status === 'waiting'; }).length;
      waitBadge.textContent = String(waitingAll);
      waitBadge.hidden = waitingAll === 0;
    }
  }

  // 💬 텍스트 | 🎨 손그림 요청 모드 전환 UI
  function renderAskMode() {
    $all('#askModeSwitch .mode-pill').forEach(function (b) {
      var on = b.getAttribute('data-kind') === askKind;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var sendBtn = $('#sendQuestion');
    if (sendBtn) sendBtn.textContent = askKind === 'drawing' ? '🎨 그림 요청 보내기' : '질문 보내기';
    renderTickets();
  }

  // ──────────────────────────────────────────────── 채팅(질문하기) 렌더링
  function replyKey(q) { return q.id + ':' + (q.reply ? q.reply.createdAt : 0); }

  function chatMessageFor(q) {
    var frag = document.createDocumentFragment();

    // 사용자 질문 말풍선
    var userMsg = el('div', { class: 'msg msg-user', 'data-qid': q.id });
    userMsg.appendChild(el('div', { class: 'bubble bubble-user', text: q.text }));
    userMsg.appendChild(el('div', { class: 'msg-time', text: Logic.formatRelative(q.createdAt, Date.now()) + ' · 나' }));
    frag.appendChild(userMsg);

    // AI(?) 답장
    var aiMsg = el('div', { class: 'msg msg-ai', 'data-qid': q.id });

    if (q.status === 'waiting' || !q.reply) {
      var statuses = Logic.THINKING_STATUSES;
      var startStatus = statuses[Math.abs(Number(q.createdAt) || 0) % statuses.length];
      var thinking = el('div', { class: 'bubble bubble-ai bubble-thinking thinking', 'data-thinking': q.id, 'data-qid': q.id });
      var dots = el('span', { class: 'thinking-dots', 'aria-hidden': 'true' });
      dots.appendChild(el('i')); dots.appendChild(el('i')); dots.appendChild(el('i'));
      thinking.appendChild(dots);
      thinking.appendChild(el('span', { class: 'thinking-label', text: '생각하는 중...' }));
      thinking.appendChild(el('span', { class: 'thinking-status', text: startStatus }));
      // ⏳ 3분 이상 대기한 내 질문 → 질문 취소 & 질문권 환불 버튼
      var refundBtn = el('button', {
        class: 'refund-btn', type: 'button', 'data-action': 'cancel-waiting', 'data-qid': q.id, 'data-refund-qid': q.id,
        title: '3분 넘게 답장이 없으면 질문을 취소하고 질문권을 돌려받을 수 있어요'
      }, '질문 취소 & 질문권 환불');
      refundBtn.hidden = !Logic.isRefundableWaiting(q, Date.now());
      thinking.appendChild(refundBtn);
      var row = el('div', { class: 'msg-ai-row' });
      row.appendChild(el('div', { class: 'ai-avatar', 'aria-hidden': 'true', text: 'AI' }));
      row.appendChild(thinking);
      aiMsg.appendChild(row);
      frag.appendChild(aiMsg);
      return frag;
    }

    var key = replyKey(q);
    // 질문하기 탭이 보이는 상태에서 새 답장이 도착했을 때만 타자기 스트리밍을 재생한다.
    // (다른 탭에 있는 동안 도착한 답장은 질문하기 탭으로 돌아올 때 스트리밍으로 보여준다)
    var shouldStream = currentView === 'chat' && !renderedReplies.has(key);
    if (shouldStream) renderedReplies.add(key);

    // 🎨 손그림 답장 — 이미지 + 캔버스 타임랩스 재생 버튼
    if (isDrawingQuestion(q)) {
      var dBubble = el('div', { class: 'bubble bubble-ai bubble-drawing stream-done' });
      var dImg = el('img', {
        class: 'drawing-img', src: resolveDrawingSrc(q.reply), alt: '사람이 그린 손그림 답장',
        'data-drawing-img': q.id
      });
      dBubble.appendChild(dImg);
      var dCap = el('span', { class: 'reply-text drawing-caption', text: q.reply.drawingCaption || q.reply.text || '' });
      dBubble.appendChild(dCap);
      if (q.reply.drawingStrokes) {
        dBubble.appendChild(el('button', { class: 'timelapse-btn', type: 'button', 'data-action': 'timelapse', 'data-qid': q.id }, '▶ 타임랩스 재생'));
      }
      var dRow = el('div', { class: 'msg-ai-row' });
      dRow.appendChild(el('div', { class: 'ai-avatar', 'aria-hidden': 'true', text: 'AI' }));
      var dBody = el('div', { class: 'msg-ai-body' });
      dBody.appendChild(dBubble);
      var dVote = buildVoteRow(q, { hidden: false });
      dBody.appendChild(dVote);
      dRow.appendChild(dBody);
      aiMsg.appendChild(dRow);
      aiMsg.classList.add('stream-finished');
      aiMsg.appendChild(el('div', { class: 'msg-time', text: 'AI · ' + q.reply.alias + ' · ' + Logic.formatRelative(q.reply.createdAt, Date.now()) + ' · 🎨 손그림' }));
      frag.appendChild(aiMsg);
      return frag;
    }

    var bubble = el('div', { class: 'bubble bubble-ai' });
    var textEl = el('span', { class: 'reply-text' });
    bubble.appendChild(textEl);
    var aiRow = el('div', { class: 'msg-ai-row' });
    aiRow.appendChild(el('div', { class: 'ai-avatar', 'aria-hidden': 'true', text: 'AI' }));
    var body = el('div', { class: 'msg-ai-body' });
    body.appendChild(bubble);

    var voteRow = buildVoteRow(q, { hidden: shouldStream });
    body.appendChild(voteRow);
    aiRow.appendChild(body);
    aiMsg.appendChild(aiRow);
    aiMsg.appendChild(el('div', { class: 'msg-time', text: 'AI · ' + q.reply.alias + ' · ' + Logic.formatRelative(q.reply.createdAt, Date.now()) }));

    if (shouldStream) {
      streamInto(textEl, q.reply.text, function () {
        bubble.classList.add('stream-done');
        aiMsg.classList.add('stream-finished');
        voteRow.hidden = false;
        scrollChat(false);
      });
    } else {
      textEl.textContent = q.reply.text;
      bubble.classList.add('stream-done');
      voteRow.hidden = false;
    }
    frag.appendChild(aiMsg);
    return frag;  }

  function myChatQuestions() {
    return state.questions
      .filter(function (q) { return q.askedBy === myId() && q.status !== 'canceled'; })
      .sort(function (a, b) { return (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : 1); });
  }

  // 🆘 위기 키워드 지원 카드 — 농담·사이버 페르소나 없이 진심으로 안내
  function buildCrisisCard(entry) {
    var card = el('article', { class: 'crisis-card', id: 'crisisCard', 'data-crisis-card': entry.id, role: 'region', 'aria-label': '위기 지원 안내' });
    card.appendChild(el('div', { class: 'crisis-icon', 'aria-hidden': 'true', text: '🤍' }));
    card.appendChild(el('h3', { class: 'crisis-title', text: '많이 힘드셨겠어요. 지금 이 마음을 혼자 감당하지 않아도 괜찮아요.' }));
    card.appendChild(el('p', { class: 'crisis-lead', text: '당신은 소중한 사람이고, 지금 느끼는 감정을 누군가와 이야기해도 괜찮아요. 아래 전화는 24시간 무료로, 비밀을 지키고 이야기를 들어줘요.' }));
    var contacts = el('div', { class: 'crisis-contacts' });
    Logic.CRISIS_RESOURCES.forEach(function (r) {
      var a = el('a', { class: 'crisis-call', href: 'tel:' + r.tel, 'data-crisis-number': r.number });
      var left = el('span', { class: 'crisis-call-info' });
      left.appendChild(el('span', { class: 'crisis-call-name', text: r.name }));
      left.appendChild(el('span', { class: 'crisis-call-hours', text: r.hours }));
      a.appendChild(left);
      a.appendChild(el('strong', { class: 'crisis-call-num', text: r.number }));
      contacts.appendChild(a);
    });
    card.appendChild(contacts);
    card.appendChild(el('p', { class: 'crisis-note', text: '지금 위험한 순간이라면 즉시 119에 연락하거나 가까운 응급실을 찾아 주세요. 이 질문은 대기실이나 다른 사람에게 전송되지 않았고, 질문권도 사용되지 않았어요.' }));
    return card;
  }

  function showCrisisCard(crisis) {
    crisisCards.push({ id: 'crisis-' + Date.now(), at: Date.now(), matched: crisis && crisis.matched });
    showChatError('');
    renderChat();
    scrollChat(true);
    showToast('질문은 전송되지 않았어요. 곁에 있는 도움을 확인해 주세요.');
  }

  function renderChat() {
    var welcome = $('#chatWelcome');
    var messages = $('#chatMessages');
    var hint = $('#chatQuickHint');
    if (!messages) return;
    var mine = myChatQuestions();
    if (welcome) welcome.hidden = mine.length > 0 || crisisCards.length > 0;
    if (hint) hint.hidden = mine.length === 0;
    messages.textContent = '';
    mine.forEach(function (q) { messages.appendChild(chatMessageFor(q)); });
    crisisCards.forEach(function (c) { messages.appendChild(buildCrisisCard(c)); });
    updateCooldownUI();
  }

  function scrollChat(force) {
    if (currentView !== 'chat') return;
    var messages = $('#chatMessages');
    if (!messages) return;
    var last = messages.lastElementChild;
    if (!last) return;
    try { last.scrollIntoView({ block: 'nearest', behavior: force ? 'smooth' : 'auto' }); } catch (e) { last.scrollIntoView(); }
  }

  // ──────────────────────────────────────────────── 쿨다운 UI
  function updateCooldownUI() {
    var now = Date.now();
    var cd = Logic.checkCooldown(state.cooldowns && state.cooldowns.lastQuestionAt, now, Logic.LIMITS.QUESTION_COOLDOWN_MS);
    var msg = $('#cooldownMsg');
    var btn = $('#sendQuestion');
    if (msg) msg.textContent = cd.ok ? '' : ('⏳ ' + cd.seconds + '초 후 다시 질문 가능');
    if (btn) btn.disabled = !cd.ok;

    var rcd = Logic.checkCooldown(state.cooldowns && state.cooldowns.lastReplyAt, now, Logic.LIMITS.REPLY_COOLDOWN_MS);
    var rEl = $('#replyCooldownMsg');
    if (rEl) rEl.textContent = rcd.ok ? '' : ('⏳ ' + rcd.seconds + '초 후 다음 답장 가능');
    var rBtn = $('#sendReply');
    if (rBtn) rBtn.disabled = !rcd.ok;
  }

  // ──────────────────────────────────────────────── 🎨 손그림 에디터 · ⏱️ 60초 타이머 · 타임랩스
  function buildClaimTimer(q, now) {
    var claim = q.claim || { at: now };
    var secs = Logic.claimSecondsLeft(claim, now);
    var level = Logic.claimTimerLevel(claim, now);
    var pct = Math.round((Logic.claimRemainingMs(claim, now) / Logic.LIMITS.CLAIM_TTL_MS) * 100);
    var cls = 'claim-timer' + (level === 'warn' ? ' is-warn' : level === 'danger' ? ' is-danger' : level === 'expired' ? ' is-expired' : '');
    var box = el('div', {
      class: cls, 'data-claim-timer': q.id, 'data-claim-at': String(claim.at), 'data-level': level,
      role: 'timer', 'aria-label': '답변 제한 시간 60초'
    });
    box.appendChild(el('span', { class: 'claim-timer-icon', 'aria-hidden': 'true', text: '⏱️' }));
    box.appendChild(document.createTextNode('답변 제한 시간 '));
    box.appendChild(el('b', { class: 'claim-timer-num', text: String(secs) }));
    box.appendChild(document.createTextNode('초'));
    var bar = el('span', { class: 'claim-timer-bar', 'aria-hidden': 'true' });
    bar.appendChild(el('i', { class: 'claim-timer-fill', style: 'width:' + Math.max(0, Math.min(100, pct)) + '%' }));
    box.appendChild(bar);
    return box;
  }

  function getDrawingEditor(qid) {
    if (!drawingEditors[qid]) {
      drawingEditors[qid] = { strokes: [], color: Logic.DRAWING_COLORS[0], size: 6, eraser: false, caption: '' };
    }
    return drawingEditors[qid];
  }

  function buildDrawingEditor(q, now) {
    var ed = getDrawingEditor(q.id);
    var editor = el('div', { class: 'reply-editor drawing-editor', 'data-drawing-editor': q.id });
    editor.appendChild(buildClaimTimer(q, now));
    var stage = el('div', { class: 'drawing-stage' });
    stage.appendChild(el('canvas', {
      id: 'drawingCanvas', class: 'drawing-canvas', width: '800', height: '600',
      'data-qid': q.id, 'aria-label': '손그림 캔버스 — 여기를 끌어서 그려 보세요'
    }));
    stage.appendChild(el('span', { class: 'drawing-stage-hint', 'aria-hidden': 'true', text: '✏️ 끌어서 그려 보세요!' }));
    editor.appendChild(stage);

    // 12가지 색상 + 지우개
    var palette = el('div', { class: 'drawing-palette', role: 'group', 'aria-label': '그림 색상 12가지 + 지우개' });
    Logic.DRAWING_COLORS.forEach(function (color, idx) {
      var on = !ed.eraser && ed.color === color;
      palette.appendChild(el('button', {
        class: 'swatch' + (on ? ' is-active' : ''), type: 'button', style: 'background:' + color,
        'data-action': 'draw-color', 'data-color': color, 'data-qid': q.id, 'data-swatch-color': color,
        'aria-label': '색상 ' + (idx + 1), 'aria-pressed': on ? 'true' : 'false'
      }));
    });
    palette.appendChild(el('button', {
      class: 'swatch swatch-eraser' + (ed.eraser ? ' is-active' : ''), type: 'button',
      'data-action': 'draw-eraser', 'data-qid': q.id, 'aria-label': '지우개', 'aria-pressed': ed.eraser ? 'true' : 'false'
    }, '🧽'));
    editor.appendChild(palette);

    // 브러시 굵기 3단계 + 되돌리기 · 전체 지우기
    var sizes = el('div', { class: 'drawing-sizes', role: 'group', 'aria-label': '브러시 굵기 3단계' });
    [{ v: 3, label: '얇게' }, { v: 6, label: '보통' }, { v: 12, label: '굵게' }].forEach(function (sz) {
      var on = ed.size === sz.v;
      sizes.appendChild(el('button', {
        class: 'size-btn' + (on ? ' is-active' : ''), type: 'button',
        'data-action': 'draw-size', 'data-size': String(sz.v), 'data-qid': q.id,
        'aria-pressed': on ? 'true' : 'false'
      }, sz.label));
    });
    var tools = el('div', { class: 'drawing-tools' });
    tools.appendChild(el('button', { id: 'drawUndoBtn', class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'draw-undo', 'data-qid': q.id }, '↩️ 되돌리기'));
    tools.appendChild(el('button', { id: 'drawClearBtn', class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'draw-clear', 'data-qid': q.id }, '🗑️ 전체 지우기'));
    sizes.appendChild(tools);
    editor.appendChild(sizes);

    // 짧은 한마디 (선택 · ≤120자)
    var cap = el('input', {
      id: 'drawingCaption', class: 'drawing-caption-input', type: 'text', maxlength: String(Logic.LIMITS.DRAWING_MAX_CAPTION),
      placeholder: '짧은 한마디 (선택 · 최대 120자)', 'data-qid': q.id, 'aria-label': '그림 한마디'
    });
    cap.value = ed.caption || '';
    editor.appendChild(cap);

    var meta = el('div', { class: 'reply-meta' });
    meta.appendChild(el('span', { id: 'drawingError', class: 'reply-error', role: 'alert' }));
    meta.appendChild(el('span', { id: 'replyCooldownMsg', class: 'reply-cooldown' }));
    meta.appendChild(el('span', { id: 'drawingCount', class: 'char-count', text: Logic.charLength(ed.caption || '') + '/' + Logic.LIMITS.DRAWING_MAX_CAPTION }));
    editor.appendChild(meta);

    var actions = el('div', { class: 'reply-actions' });
    actions.appendChild(el('button', { id: 'sendDrawingReply', class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'send-drawing-reply', 'data-qid': q.id }, '🎨 그림 답장 보내기'));
    actions.appendChild(el('button', { id: 'skipReply', class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'skip', 'data-qid': q.id }, '건너뛰기'));
    actions.appendChild(el('button', { class: 'link-btn is-danger', type: 'button', 'data-action': 'report', 'data-target': 'question', 'data-qid': q.id }, '🚨 신고'));
    var mineDel = adminDeleteBtn(q.id, 'waiting');
    if (mineDel) actions.appendChild(mineDel);
    editor.appendChild(actions);
    return editor;
  }

  function updateDrawingToolUI(qid) {
    var ed = getDrawingEditor(qid);
    var root = document.querySelector('.drawing-editor[data-drawing-editor="' + qid + '"]');
    if (!root) return;
    $all('.swatch[data-swatch-color]', root).forEach(function (b) {
      var on = !ed.eraser && b.getAttribute('data-swatch-color') === ed.color;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var er = $('.swatch-eraser', root);
    if (er) { er.classList.toggle('is-active', ed.eraser); er.setAttribute('aria-pressed', ed.eraser ? 'true' : 'false'); }
    $all('.size-btn', root).forEach(function (b) {
      var on = Number(b.getAttribute('data-size')) === ed.size;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var undo = $('#drawUndoBtn', root); if (undo) undo.disabled = ed.strokes.length === 0;
    var clear = $('#drawClearBtn', root); if (clear) clear.disabled = ed.strokes.length === 0;
  }

  function initDrawingCanvas(qid) {
    var canvas = document.querySelector('#drawingCanvas');
    if (!canvas) return;
    var ed = getDrawingEditor(qid);
    function toLogical(ev) {
      var rect = canvas.getBoundingClientRect();
      var w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      var x = ((ev.clientX - rect.left) / w) * Logic.DRAWING_CANVAS.width;
      var y = ((ev.clientY - rect.top) / h) * Logic.DRAWING_CANVAS.height;
      x = Math.max(0, Math.min(Logic.DRAWING_CANVAS.width, x));
      y = Math.max(0, Math.min(Logic.DRAWING_CANVAS.height, y));
      return [Math.round(x), Math.round(y)];
    }
    canvas.addEventListener('pointerdown', function (ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ev.preventDefault();
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      var p = toLogical(ev);
      var stroke = { color: ed.eraser ? '#ffffff' : ed.color, size: ed.size, eraser: !!ed.eraser, points: [p] };
      ed.strokes.push(stroke);
      drawingDrag = { qid: qid, pointerId: ev.pointerId, stroke: stroke };
      paintCanvasNow(canvas, ed.strokes);
      updateDrawingToolUI(qid);
    });
    canvas.addEventListener('pointermove', function (ev) {
      if (!drawingDrag || drawingDrag.qid !== qid || drawingDrag.pointerId !== ev.pointerId) return;
      ev.preventDefault();
      var p = toLogical(ev);
      var pts = drawingDrag.stroke.points;
      var last = pts[pts.length - 1];
      if (last && last[0] === p[0] && last[1] === p[1]) return;
      pts.push(p);
      paintCanvasNow(canvas, ed.strokes);
    });
    function endDrag(ev) {
      if (drawingDrag && drawingDrag.qid === qid) drawingDrag = null;
      if (ev && ev.pointerId != null) { try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ } }
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    paintCanvasNow(canvas, ed.strokes);
    updateDrawingToolUI(qid);
  }

  // ▶ 타임랩스 재생 (획을 점 순서대로 다시 그린다)
  function stopTimelapse() {
    if (timelapseState && timelapseState.timer) clearInterval(timelapseState.timer);
    timelapseState = null;
  }

  function paintTimelapseFrame(maxPoints) {
    if (!timelapseState) return;
    var canvas = $('#timelapseCanvas');
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    paintStrokes(ctx, timelapseState.strokes, canvas.width / Logic.DRAWING_CANVAS.width, { maxPoints: maxPoints });
    var total = Math.max(1, timelapseState.totalPoints);
    var pct = Math.max(0, Math.min(100, Math.round((maxPoints / total) * 100)));
    var pEl = $('#timelapseProgress');
    if (pEl) pEl.textContent = pct + '%';
  }

  function playTimelapse() {
    if (!timelapseState) return;
    if (timelapseState.timer) clearInterval(timelapseState.timer);
    var total = timelapseState.totalPoints;
    var duration = Math.min(6000, Math.max(1400, total * 7));
    timelapseState.duration = duration;
    timelapseState.startedAt = Date.now();
    paintTimelapseFrame(0);
    timelapseState.timer = setInterval(function () {
      if (!timelapseState) return;
      var elapsed = Date.now() - timelapseState.startedAt;
      var progress = Math.min(1, elapsed / timelapseState.duration);
      var framePts = Math.max(1, Math.floor(total * progress));
      paintTimelapseFrame(framePts);
      if (progress >= 1) {
        clearInterval(timelapseState.timer);
        timelapseState.timer = null;
        paintTimelapseFrame(total);
      }
    }, 40);
  }

  function openTimelapse(qid) {
    var q = findQuestion(qid);
    if (!q || !q.reply || !q.reply.drawingStrokes) { showToast('타임랩스 데이터가 없어요.'); return; }
    var strokes = Logic.parseStrokes(q.reply.drawingStrokes);
    if (!strokes.length) { showToast('타임랩스 데이터가 없어요.'); return; }
    stopTimelapse();
    var totalPoints = 0;
    strokes.forEach(function (s) { totalPoints += s.points.length; });
    timelapseState = { qid: qid, strokes: strokes, totalPoints: Math.max(1, totalPoints), timer: null, startedAt: 0, duration: 1500 };
    var cap = $('#timelapseCaption');
    if (cap) cap.textContent = (q.reply.drawingCaption || q.reply.text || '') + ' — ' + q.reply.alias;
    var modal = $('#timelapseModal');
    if (modal) modal.hidden = false;
    playTimelapse();
  }

  function closeTimelapse() {
    stopTimelapse();
    var modal = $('#timelapseModal');
    if (modal) modal.hidden = true;
  }

  // ──────────────────────────────────────────────── AI인 척하기(대기실) 렌더링
  function buildWaitingCard(q, now) {
    var cs = Logic.claimState(q, myId(), now);
    var card = el('article', { class: 'wait-card' + (cs === 'mine' ? ' is-mine' : cs === 'other' ? ' is-other' : ''), 'data-qid': q.id, 'data-claim': cs });
    var top = el('div', { class: 'wait-top' });
    var topLeft = el('div', { class: 'wait-top-left' });
    topLeft.appendChild(el('span', { class: 'wait-badge', 'data-wait-created': String(q.createdAt), text: '⏳ ' + Logic.formatWait(q.createdAt, now) }));
    if (q.kind === 'drawing') topLeft.appendChild(el('span', { class: 'kind-badge', text: '🎨 그림 요청' }));
    top.appendChild(topLeft);
    top.appendChild(el('span', { class: 'msg-time', text: '질문 #' + String(q.id).slice(-4) }));
    card.appendChild(top);
    card.appendChild(el('p', { class: 'wait-q', text: q.text }));

    if (cs === 'other') {
      card.appendChild(el('div', { class: 'claim-lock' }, ['⏳ 다른 알바가 답변 작성 중... (1분 뒤 자동 해제)']));
      var otherActions = [
        el('button', { class: 'btn btn-small btn-ghost', type: 'button', disabled: true }, '작성 중'),
        el('button', { class: 'link-btn is-danger', type: 'button', 'data-action': 'report', 'data-target': 'question', 'data-qid': q.id }, '🚨 신고')
      ];
      var otherDel = adminDeleteBtn(q.id, 'waiting');
      if (otherDel) otherActions.push(otherDel);
      card.appendChild(el('div', { class: 'wait-actions' }, otherActions));
      return card;
    }

    if (cs === 'free') {
      var freeActions = [
        el('button', { class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'claim', 'data-qid': q.id, id: 'claimBtn' }, '✍️ AI인 척하기'),
        el('button', { class: 'link-btn is-danger', type: 'button', 'data-action': 'report', 'data-target': 'question', 'data-qid': q.id }, '🚨 신고')
      ];
      var freeDel = adminDeleteBtn(q.id, 'waiting');
      if (freeDel) freeActions.push(freeDel);
      card.appendChild(el('div', { class: 'wait-actions' }, freeActions));
      return card;
    }

    // mine: 답장 에디터 (🎨 그림 요청이면 손그림 캔버스 에디터 · 둘 다 60초 타이머)
    if (q.kind === 'drawing') {
      card.appendChild(buildDrawingEditor(q, now));
      return card;
    }
    var editor = el('div', { class: 'reply-editor' });
    editor.appendChild(buildClaimTimer(q, now));
    var ta = el('textarea', {
      id: 'replyInput', class: 'reply-input', rows: '4', maxlength: '500',
      placeholder: 'AI인 척 자연스럽게 답장을 써 보세요... (Ctrl+Enter 로 전송)',
      'aria-label': '답장 입력', 'data-qid': q.id
    });
    ta.value = drafts[q.id] || '';
    editor.appendChild(ta);

    var chips = el('div', { class: 'ai-chips', 'aria-label': 'AI 말투 퀵버튼' });
    Logic.AI_PHRASES.forEach(function (phrase) {
      chips.appendChild(el('button', { class: 'ai-chip', type: 'button', 'data-action': 'ai-chip', 'data-phrase': phrase }, phrase));
    });
    editor.appendChild(chips);

    var meta = el('div', { class: 'reply-meta' });
    meta.appendChild(el('span', { id: 'replyError', class: 'reply-error', role: 'alert' }));
    meta.appendChild(el('span', { id: 'replyCooldownMsg', class: 'reply-cooldown' }));
    meta.appendChild(el('span', { id: 'replyCount', class: 'char-count', text: (ta.value.length) + '/500' }));
    editor.appendChild(meta);

    var actions = el('div', { class: 'reply-actions' });
    actions.appendChild(el('button', { id: 'sendReply', class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'send-reply', 'data-qid': q.id }, '🚀 답장 보내기'));
    actions.appendChild(el('button', { id: 'skipReply', class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'skip', 'data-qid': q.id }, '건너뛰기'));
    actions.appendChild(el('button', { class: 'link-btn is-danger', type: 'button', 'data-action': 'report', 'data-target': 'question', 'data-qid': q.id }, '🚨 신고'));
    var mineDel = adminDeleteBtn(q.id, 'waiting');
    if (mineDel) actions.appendChild(mineDel);
    editor.appendChild(actions);
    card.appendChild(editor);
    return card;
  }

  function renderAnswer() {
    var root = $('#answerRoot');
    if (!root) return;
    var now = Date.now();

    // 포커스/커서 보존 (입력 중 재렌더 대비)
    var active = document.activeElement;
    var activeId = active && active.id ? active.id : null;
    var selStart = null, selEnd = null;
    if (activeId && (activeId === 'replyInput' || activeId === 'aliasInput') && typeof active.selectionStart === 'number') {
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
    }

    var stats = Logic.tallySync(state.questions, myId());
    root.textContent = '';

    // 대시보드
    var dash = el('section', { class: 'dash-card', 'aria-label': '내 알바 대시보드' });
    var head = el('div', { class: 'dash-head' });
    head.appendChild(el('h2', { class: 'dash-title', text: '🎭 내 알바 대시보드' }));
    head.appendChild(el('span', { class: 'dash-alias-tag', id: 'aliasTag', text: state.alias }));
    dash.appendChild(head);

    var statsRow = el('div', { class: 'dash-stats' });
    var s1 = el('div', { class: 'dash-stat', 'data-stat': 'answered' }, [el('b', { id: 'statAnswered', text: String(stats.answeredCount) }), el('small', { text: '내가 답한 질문' })]);
    var s2 = el('div', { class: 'dash-stat', 'data-stat': 'fooled' }, [el('b', { id: 'statFooled', text: String(stats.fooledCount) }), el('small', { text: '속인 횟수 (속았다 표)' })]);
    var s3 = el('div', { class: 'dash-stat', 'data-stat': 'sync' }, [el('b', { id: 'statSync', text: stats.syncRate + '%' }), el('small', { text: 'AI 싱크로율' })]);
    statsRow.appendChild(s1); statsRow.appendChild(s2); statsRow.appendChild(s3);
    dash.appendChild(statsRow);
    var syncBar = el('div', { class: 'sync-bar', role: 'img', 'aria-label': 'AI 싱크로율 ' + stats.syncRate + '%' });
    syncBar.appendChild(el('span', { style: 'width:' + stats.syncRate + '%' }));
    dash.appendChild(syncBar);
    dash.appendChild(el('div', { class: 'dash-ticket-note', id: 'dashTicketNote', text: '🎟️ 질문권 ' + Logic.normalizeTickets(state.tickets) + '장 · 답장하면 +1 바로 충전 · 내일 0시에 2장 자동 충전돼요' }));
    dash.appendChild(el('div', { class: 'invite-row' }, [
      el('span', { id: 'inviteRowText', text: '👥 친구 초대 · 초대한 친구 ' + invitedCountNow() + '명' }),
      el('button', { id: 'openInviteFromDash', class: 'btn btn-small btn-soft', type: 'button', 'data-action': 'open-invite' }, '🎁 친구 초대하기')
    ]));

    var aliasRow = el('div', { class: 'alias-row' }, [
      el('span', { text: '내 알바명' }),
      el('strong', { id: 'aliasLabel', text: state.alias }),
      el('button', { id: 'editAliasBtn', class: 'link-btn', type: 'button', 'data-action': 'edit-alias' }, '✏️ 변경')
    ]);
    dash.appendChild(aliasRow);

    if (aliasEditing) {
      var aliasEditor = el('div', { class: 'alias-editor' });
      aliasEditor.appendChild(el('input', {
        id: 'aliasInput', class: 'alias-input', type: 'text', maxlength: '12',
        placeholder: '알바명 (최대 12자)', 'aria-label': '알바명 입력'
      }));
      aliasEditor.appendChild(el('button', { id: 'saveAliasBtn', class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'save-alias' }, '저장'));
      aliasEditor.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'cancel-alias' }, '취소'));
      aliasEditor.appendChild(el('span', { id: 'aliasError', class: 'alias-error', role: 'alert', text: aliasError || '' }));
      dash.appendChild(aliasEditor);
      var inp = $('#aliasInput', aliasEditor);
      inp.value = state.alias;
    }
    root.appendChild(dash);

    // 대기 중인 질문
    var waiting = state.questions
      .filter(function (q) { return q.status === 'waiting'; })
      .sort(function (a, b) { return (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : 1); });

    var secHead = el('div', { class: 'section-head' }, [
      el('h2', { text: '📬 대기 중인 질문' }),
      el('span', { class: 'count', id: 'waitingCount', text: waiting.length + '개' })
    ]);
    root.appendChild(secHead);

    if (!waiting.length) {
      var empty = el('div', { class: 'empty-state', id: 'waitingEmpty' });
      empty.appendChild(el('div', { class: 'empty-icon', 'aria-hidden': 'true', text: '🎭' }));
      empty.appendChild(el('h3', { class: 'empty-title', text: '대기 중인 질문이 없어요' }));
      empty.appendChild(el('p', { class: 'empty-sub', text: '누군가 질문을 올리면 여기에 나타나요. 먼저 질문을 던져볼까요? 질문하면 질문권 1장이 사용돼요.' }));
      empty.appendChild(el('button', { id: 'goChatFromEmpty', class: 'btn btn-primary', type: 'button', 'data-action': 'go-chat' }, '💬 먼저 질문 던지러 가기'));
      root.appendChild(empty);
    } else {
      var list = el('div', { class: 'waiting-list', id: 'waitingList' });
      waiting.forEach(function (q) { list.appendChild(buildWaitingCard(q, now)); });
      root.appendChild(list);
    }

    // 🎨 내가 점유한 손그림 요청이 있으면 캔버스 초기화(저장된 획 복원)
    var mineDrawing = waiting.filter(function (q) {
      return q.kind === 'drawing' && Logic.claimState(q, myId(), now) === 'mine';
    })[0];
    if (mineDrawing) initDrawingCanvas(mineDrawing.id);

    // 포커스 복원
    if (activeId) {
      var target = document.getElementById(activeId);
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) {
        try {
          target.focus({ preventScroll: true });
          if (selStart != null) target.setSelectionRange(selStart, selEnd);
        } catch (e) { /* ignore */ }
      }
    }
    updateCooldownUI();
  }

  // ──────────────────────────────────────────────── 피드 렌더링
  function renderFeed() {
    var listEl = $('#feedList');
    if (!listEl) return;
    var items = Logic.sortFeed(state.questions, sortMode);
    $all('.sort-btn').forEach(function (b) {
      var on = b.getAttribute('data-sort') === sortMode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    listEl.textContent = '';
    if (!items.length) {
      var empty = el('div', { class: 'empty-state', id: 'feedEmpty' });
      empty.appendChild(el('div', { class: 'empty-icon', 'aria-hidden': 'true', text: '🏆' }));
      empty.appendChild(el('h3', { class: 'empty-title', text: '아직 명답변이 없어요' }));
      empty.appendChild(el('p', { class: 'empty-sub', text: '누군가 질문에 답장하면 여기에 명답이 차곡차곡 쌓여요.' }));
      listEl.appendChild(empty);
      return;
    }
    items.forEach(function (q) {
      var card = el('article', { class: 'feed-card', 'data-qid': q.id });
      var qRow = el('div', { class: 'feed-q' });
      qRow.appendChild(el('span', { class: 'q-mark', text: 'Q.' }));
      qRow.appendChild(el('p', { text: q.text }));
      if (isDrawingQuestion(q)) qRow.appendChild(el('span', { class: 'kind-badge', text: '🎨 그림 요청' }));
      card.appendChild(qRow);

      var aBox = el('div', { class: 'feed-a' });
      aBox.appendChild(el('span', { class: 'ai-badge', text: '🤖 AI(인 척)' }));
      if (isDrawingQuestion(q)) {
        aBox.appendChild(el('img', {
          class: 'drawing-img feed-drawing-img', src: resolveDrawingSrc(q.reply),
          alt: '사람이 그린 손그림 답장', 'data-drawing-img': q.id
        }));
        aBox.appendChild(el('div', { class: 'reply-text drawing-caption', text: q.reply.drawingCaption || q.reply.text || '' }));
        if (q.reply.drawingStrokes) {
          aBox.appendChild(el('button', { class: 'timelapse-btn', type: 'button', 'data-action': 'timelapse', 'data-qid': q.id }, '▶ 타임랩스 재생'));
        }
      } else {
        aBox.appendChild(el('div', { class: 'reply-text', text: q.reply.text }));
      }
      aBox.appendChild(el('div', { class: 'feed-alias', text: '— ' + q.reply.alias + ' · ' + Logic.formatRelative(q.reply.createdAt, Date.now()) }));
      card.appendChild(aBox);

      card.appendChild(buildVoteRow(q));
      var feedDel = adminDeleteBtn(q.id, 'feed');
      if (feedDel) {
        var adminRow = el('div', { class: 'admin-inline-actions' });
        adminRow.appendChild(feedDel);
        card.appendChild(adminRow);
      }
      listEl.appendChild(card);
    });
  }

  // ──────────────────────────────────────────────── 전체 렌더
  function renderAll() {
    renderTickets();
    renderChat();
    if (currentView === 'answer') renderAnswer();
    if (currentView === 'feed') renderFeed();
    updateAdminUI();
  }

  function switchView(view) {
    if (view !== 'chat' && view !== 'answer' && view !== 'feed') return;
    currentView = view;
    $all('.view').forEach(function (v) { v.classList.toggle('is-active', v.getAttribute('data-view') === view); });
    $all('.tab').forEach(function (t) {
      var on = t.getAttribute('data-view') === view;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (view === 'chat') renderChat();
    if (view === 'answer') renderAnswer();
    if (view === 'feed') renderFeed();
    try { window.scrollTo({ top: 0, behavior: 'auto' }); } catch (e) { window.scrollTo(0, 0); }
  }

  // ──────────────────────────────────────────────── 질문 제출
  function showChatError(msg) {
    var e = $('#questionError');
    if (e) e.textContent = msg || '';
  }

  function updateQuestionCount() {
    var input = $('#questionInput');
    var c = $('#questionCount');
    if (!input || !c) return;
    var n = Logic.charLength(input.value);
    c.textContent = n + '/300';
    c.classList.toggle('is-near', n > 280);
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 140) + 'px';
  }

  function showFreeNote() {
    var note = $('#freeAskNote');
    if (!note) return;
    note.hidden = false;
    if (freeNoteTimer) clearTimeout(freeNoteTimer);
    freeNoteTimer = setTimeout(function () { note.hidden = true; }, 6000);
  }

  function submitQuestion(raw) {
    // 🆘 위기 키워드 감지 — 검증·쿨다운·티켓 차감 없이 즉시 지원 카드만 보여준다 (대기실·다른 사람에게 전송 안 함)
    var crisis = Logic.detectCrisisKeyword(raw);
    if (crisis.crisis) {
      var crisisInput = $('#questionInput');
      if (crisisInput) { crisisInput.value = ''; updateQuestionCount(); }
      showCrisisCard(crisis);
      return Promise.resolve(false);
    }

    var v = Logic.validateQuestion(raw);
    if (!v.ok) { showChatError(v.error); showToast(v.error); return Promise.resolve(false); }

    var now = Date.now();
    var cd = Logic.checkCooldown(state.cooldowns && state.cooldowns.lastQuestionAt, now, Logic.LIMITS.QUESTION_COOLDOWN_MS);
    if (!cd.ok) {
      showChatError('잠깐만요! ' + cd.seconds + '초 후에 다시 질문할 수 있어요.');
      return Promise.resolve(false);
    }
    // 티켓 0 + 대기 질문 있음 → 배너를 띄우고 차단
    var waitingOthers = waitingOthersCount();
    var askDecision = Logic.canAskQuestion(state.tickets, waitingOthers);
    if (!askDecision.ok) {
      showChatError(Logic.ticketBlockedMessage(waitingOthers));
      renderTickets();
      var banner = $('#ticketBanner');
      if (banner) { banner.hidden = false; }
      showToast('🎟️ 질문권이 다 떨어졌어요! 답장하면 +1 충전돼요.');
      return Promise.resolve(false);
    }

    showChatError('');
    var kind = askKind === 'drawing' ? 'drawing' : 'text';
    return store.addQuestion(v.value, { kind: kind }).then(function (res) {
      if (!res || !res.ok) {
        if (res && res.code === 'no_ticket') {
          showChatError(res.message || Logic.ticketBlockedMessage(waitingOthers));
          renderTickets();
          showToast('🎟️ 질문권이 다 떨어졌어요! 답장하면 +1 충전돼요.');
        } else if (res && res.code === 'cooldown') {
          showChatError('잠깐만요! ' + res.seconds + '초 후에 다시 질문할 수 있어요.');
        } else {
          var m = (res && res.message) || '질문을 보내지 못했어요. 잠시 후 다시 시도해 주세요.';
          showChatError(m); showToast(m);
        }
        return false;
      }
      var input = $('#questionInput');
      if (input) { input.value = ''; updateQuestionCount(); }
      var drawTag = kind === 'drawing' ? '🎨 그림 요청' : '질문';
      if (res.free) {
        showFreeNote();
        showToast('지금 대기 중인 질문이 없어 무료로 보냈어요!');
      } else {
        showToast(drawTag + ' 전송 완료! 🎟️ 질문권 -1');
      }
      renderAll();
      scrollChat(true);
      return true;
    });
  }

  // ──────────────────────────────────────────────── 답장(대기실) 액션
  function findQuestion(qid) {
    return state.questions.find(function (q) { return q.id === qid; });
  }

  function handleClaim(qid) {
    // 내가 잡고 있던 다른 질문은 먼저 놓아준다
    var mine = state.questions.filter(function (q) {
      return q.status === 'waiting' && q.claim && q.claim.by === myId() && q.id !== qid && Logic.isClaimActive(q.claim, Date.now());
    });
    var chain = Promise.resolve();
    mine.forEach(function (q) {
      chain = chain.then(function () { drafts[q.id] = drafts[q.id]; return store.releaseClaim(q.id); });
    });
    return chain.then(function () { return store.claimQuestion(qid); }).then(function (res) {
      if (!res || !res.ok) {
        if (res && res.code === 'claimed') showToast('다른 알바가 먼저 집었어요! 다른 질문을 골라 주세요.');
        else if (res && res.code === 'not_waiting') showToast('이미 답장이 달린 질문이에요.');
        else showToast((res && res.message) || '질문을 집지 못했어요. 잠시 후 다시 시도해 주세요.');
        if (currentView === 'answer') renderAnswer();
        return;
      }
      if (drafts[qid] == null) drafts[qid] = '';
      renderAnswer();
      var ta = $('#replyInput');
      if (ta) ta.focus();
    });
  }

  function handleSkip(qid) {
    delete drafts[qid];
    return store.releaseClaim(qid).then(function () {
      showToast('건너뛰었어요. 다음 질문을 기다릴게요.');
      renderAnswer();
    });
  }

  function insertAtCursor(textarea, phrase) {
    var start = textarea.selectionStart != null ? textarea.selectionStart : textarea.value.length;
    var end = textarea.selectionEnd != null ? textarea.selectionEnd : textarea.value.length;
    var value = textarea.value;
    var before = value.slice(0, start);
    var after = value.slice(end);
    var insert = phrase;
    // 앞에 글자가 붙어 있으면 띄어쓰기 한 칸
    if (before && !/\s$/.test(before)) insert = ' ' + insert;
    // 뒤에 글자가 바로 붙어 있으면 띄어쓰기 한 칸
    if (after && !/^\s/.test(after)) insert = insert + ' ';
    textarea.value = before + insert + after;
    var pos = (before + insert).length;
    try { textarea.setSelectionRange(pos, pos); } catch (e) { /* ignore */ }
    textarea.focus();
    return textarea.value;
  }

  function handleSendReply(qid) {
    var ta = $('#replyInput');
    var raw = ta ? ta.value : (drafts[qid] || '');
    var v = Logic.validateReply(raw);
    var errEl = $('#replyError');
    if (!v.ok) {
      if (errEl) errEl.textContent = v.error;
      showToast(v.error);
      return Promise.resolve(false);
    }
    if (errEl) errEl.textContent = '';
    return store.answerQuestion(qid, v.value).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '';
        if (res && res.code === 'cooldown') msg = '준비 중이에요! ' + res.seconds + '초 후에 다음 답장을 보낼 수 있어요.';
        else if (res && res.code === 'claimed') msg = '다른 알바가 답변을 쓰고 있어요. 다른 질문을 골라 주세요.';
        else if (res && res.code === 'not_waiting') msg = '이미 답장이 달린 질문이에요.';
        if (!msg) msg = '답장을 보내지 못했어요. 잠시 후 다시 시도해 주세요.';
        var e2 = $('#replyError');
        if (e2) e2.textContent = msg;
        showToast(msg);
        if (res && (res.code === 'claimed' || res.code === 'not_waiting')) renderAnswer();
        return false;
      }
      delete drafts[qid];
      if (res.ticketGained > 0) showToast('답장 완료! 질문권 +1 충전됐어요 🎟️');
      else showToast('답장 완료! 질문권은 이미 가득(최대 10장)이에요 🎟️');
      renderAll();
      return true;
    });
  }

  // 🎨 손그림 답장 전송 — 캔버스 → 한도 내 data URL + 획 압축 JSON + 한마디 검증
  function handleSendDrawingReply(qid) {
    var ed = drawingEditors[qid];
    var errEl = $('#drawingError');
    if (!ed || !ed.strokes.length) {
      var msg0 = '그림을 먼저 그려 주세요! 🎨';
      if (errEl) errEl.textContent = msg0;
      showToast(msg0);
      return Promise.resolve(false);
    }
    var caption = ed.caption || '';
    var captionCheck = Logic.validateDrawingCaption(caption);
    if (!captionCheck.ok) {
      if (errEl) errEl.textContent = captionCheck.error;
      showToast(captionCheck.error);
      return Promise.resolve(false);
    }
    var imageData = exportDrawingImage(ed.strokes);
    var compact = Logic.compactStrokes(ed.strokes);
    var payload = Logic.validateDrawingReply({ imageData: imageData, strokes: compact, caption: captionCheck.value });
    if (!payload.ok) {
      if (errEl) errEl.textContent = payload.error;
      showToast(payload.error);
      return Promise.resolve(false);
    }
    if (errEl) errEl.textContent = '';
    return store.answerQuestion(qid, payload.text, {
      drawing: { data: payload.imageData, caption: payload.caption, strokes: payload.strokesJson }
    }).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '';
        if (res && res.code === 'cooldown') msg = '준비 중이에요! ' + res.seconds + '초 후에 다음 답장을 보낼 수 있어요.';
        else if (res && res.code === 'claimed') msg = '다른 알바가 답변을 쓰고 있어요. 다른 질문을 골라 주세요.';
        else if (res && res.code === 'not_waiting') msg = '이미 답장이 달린 질문이에요.';
        if (!msg) msg = '그림 답장을 보내지 못했어요. 잠시 후 다시 시도해 주세요.';
        var e2 = $('#drawingError');
        if (e2) e2.textContent = msg;
        showToast(msg);
        if (res && (res.code === 'claimed' || res.code === 'not_waiting')) renderAnswer();
        return false;
      }
      delete drafts[qid];
      delete drawingEditors[qid];
      if (res.ticketGained > 0) showToast('그림 답장 완료! 질문권 +1 충전됐어요 🎟️');
      else showToast('그림 답장 완료! 질문권은 이미 가득(최대 10장)이에요 🎟️');
      renderAll();
      return true;
    });
  }

  // ⏳ 3분 넘게 대기한 내 질문 취소 + 질문권 1장 환불 (질문 id당 1회)
  function handleCancelWaiting(qid) {
    return Promise.resolve(store.cancelQuestion(qid)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '';
        if (res && res.code === 'not_elapsed') msg = '아직 3분이 지나지 않았어요. 조금 더 기다려 주세요.';
        else if (res && res.code === 'not_waiting') msg = '이미 답장이 달렸거나 취소된 질문이에요.';
        if (!msg) msg = '질문을 취소하지 못했어요. 잠시 후 다시 시도해 주세요.';
        showToast(msg);
        renderAll();
        return false;
      }
      delete drafts[qid];
      delete drawingEditors[qid];
      if (res.refunded && res.gained > 0) showToast('질문을 취소하고 질문권 1장을 돌려드렸어요 🎟️');
      else if (res.refunded) showToast('질문을 취소했어요. (질문권은 이미 최대 10장이에요 🎟️)');
      else showToast('질문을 취소했어요.');
      renderAll();
      return true;
    });
  }

  function handleSaveAlias() {
    var inp = $('#aliasInput');
    var v = Logic.validateAlias(inp ? inp.value : '');
    if (!v.ok) {
      aliasError = v.error;
      renderAnswer();
      var again = $('#aliasInput');
      if (again) again.focus();
      return;
    }
    aliasError = '';
    return store.setAlias(v.value).then(function () {
      aliasEditing = false;
      showToast('알바명을 "' + v.value + '"(으)로 바꿨어요.');
      renderAnswer();
    });
  }

  // ──────────────────────────────────────────────── 🎁 친구 초대(추천) 보상
  function buildMyInviteUrl() {
    return Logic.buildInviteUrl(myId(), { origin: location.origin, pathname: location.pathname });
  }

  function invitedCountNow() {
    if (store && store.mode === 'firebase') {
      var n = state.invitedCount != null ? state.invitedCount : Shared.getInvitedCount();
      return Math.max(0, Number(n) || 0);
    }
    return (state.referrals || []).filter(function (e) { return e && e.inviterId === myId(); }).length;
  }

  function cleanRefFromUrl() {
    try {
      if (location.search) history.replaceState(null, document.title, location.pathname + (location.hash || ''));
    } catch (e) { /* ignore */ }
  }

  // 새 방문자가 ?ref=초대자ID 로 들어왔을 때 (앱 시작 후 1회)
  function handleIncomingReferral() {
    if (!pendingRef) return Promise.resolve();
    var ref = pendingRef;
    pendingRef = '';
    var verdict = Logic.evaluateReferral({ ref: ref, myId: myId(), alreadyRedeemed: Shared.getRedeemedRef() });
    if (verdict.code === 'self') {
      showToast('내 초대 링크예요! 친구에게 공개해 보세요 😄');
      return Promise.resolve();
    }
    if (verdict.code === 'already') {
      showToast('이미 초대 보너스를 받은 브라우저예요 — 보너스는 한 번만 받을 수 있어요.');
      return Promise.resolve();
    }
    if (!verdict.ok) return Promise.resolve();

    Shared.setRedeemedRef(ref);
    var bonus = Logic.applyInviteeBonus(Shared.getTickets());
    Shared.setTickets(bonus.tickets);
    bumpTicketBadge();
    if (bonus.gained > 0) showToast('친구 초대로 들어왔어요! 질문권 +1 보너스 🎟️');
    else showToast('친구 초대로 들어왔어요! (질문권은 이미 최대 10장이에요 🎟️)');

    if (store.mode === 'demo') {
      Shared.addReferralEvent({
        id: Shared.newId('ref'),
        inviterId: ref,
        inviteeId: myId(),
        createdAt: Date.now(),
        claimed: false
      });
      if (typeof store.announce === 'function') store.announce();
      state = store.getState();
      lastTickets = Logic.normalizeTickets(state.tickets);
      renderAll();
      return Promise.resolve();
    }

    // 실시간(Firebase) 모드: referrals 문서 기록 — 규칙 미게시(permission-denied)라도 앱을 망뜨리지 않는다
    return store.submitReferral(ref).then(function (res) {
      if (res && !res.ok && res.code === 'permission') {
        referralPermissionIssue = true;
        console.warn('[휴먼AI] referrals 보안 규칙이 아직 게시되지 않아 초대 기록을 저장하지 못했어요.');
      }
      state = store.getState();
      lastTickets = Logic.normalizeTickets(state.tickets);
      renderAll();
    }).catch(function () { /* 절대 앱을 망가뜨리지 않음 */ });
  }

  // 체험 모드: 내가 초대한 사람이 생기면(다른 탭의 localStorage + BroadcastChannel 동기화) 바로 +2장 지급
  function processPendingDemoReferrals() {
    if (!store || store.mode !== 'demo' || referralBusy) return;
    var me = myId();
    var events = Shared.getReferralEvents();
    var unclaimed = events.filter(function (e) { return e && e.inviterId === me && e.claimed === false; });
    if (!unclaimed.length) return;
    var now = Date.now();
    var claims = Shared.getReferralClaims(now);
    var reward = Logic.applyReferralRewards(Shared.getTickets(), unclaimed.length, claims.count);
    if (reward.claimedCount <= 0) return;
    referralBusy = true;
    try {
      for (var i = 0; i < reward.claimedCount; i++) { unclaimed[i].claimed = true; unclaimed[i].claimedAt = now; }
      Shared.setReferralClaims({ date: claims.date, count: reward.dailyUsed });
      Shared.setReferralEvents(events);
      Shared.setTickets(reward.tickets);
    } finally { referralBusy = false; }
    if (reward.gained > 0) showToast('친구 초대 보상! 질문권 +' + reward.gained + '장 충전됐어요 🎟️');
    else showToast('친구 초대 보상 처리! 질문권은 이미 가득(최대 10장)이에요 🎟️');
    bumpTicketBadge();
    state.tickets = Shared.getTickets();
    lastTickets = Logic.normalizeTickets(state.tickets);
    state.referrals = Shared.getReferralEvents().filter(function (e) { return e && e.inviterId === me; });
    state.invitedCount = state.referrals.length;
    if (typeof store.announce === 'function') store.announce();
    renderAll();
    refreshInviteModal();
  }

  // 실시간 모드: 내가 초대한 사람의 미처리 referrals 를 조회 → claimed 처리 + +2장 (하루 5명 · 최대 10장)
  function pollFirebaseReferrals(force) {
    if (!store || store.mode !== 'firebase' || typeof store.claimInviterReferrals !== 'function') return Promise.resolve();
    var now = Date.now();
    if (!force && now - lastReferralPoll < 10000) return Promise.resolve();
    lastReferralPoll = now;
    return store.claimInviterReferrals().then(function (res) {
      if (!res) return;
      if (!res.ok) {
        if (res.code === 'permission') {
          referralPermissionIssue = true;
          refreshInviteModal();
        }
        return;
      }
      referralPermissionIssue = false;
      state.invitedCount = res.invitedCount;
      state.tickets = res.tickets;
      if (res.claimed > 0) {
        bumpTicketBadge();
        lastTickets = Logic.normalizeTickets(state.tickets);
        if (res.gained > 0) showToast('친구 초대 보상! 질문권 +' + res.gained + '장 충전됐어요 🎟️');
        else showToast('친구 초대 보상 처리! 질문권은 이미 가득(최대 10장)이에요 🎟️');
        renderAll();
      }
      refreshInviteModal();
    }).catch(function () { /* 절대 앱을 망가뜨리지 않음 */ });
  }

  function refreshInviteModal() {
    var ruleEl = $('#inviteRuleText');
    if (ruleEl) ruleEl.textContent = Logic.INVITE_RULE_TEXT;
    var input = $('#inviteLinkInput');
    if (input) input.value = buildMyInviteUrl();
    var countEl = $('#inviteCount');
    if (countEl) countEl.textContent = '👥 초대한 친구 ' + invitedCountNow() + '명';
    var ticketsEl = $('#inviteTickets');
    if (ticketsEl) ticketsEl.textContent = '🎟️ 내 질문권 ' + Logic.normalizeTickets(state.tickets) + '장';
    var errEl = $('#inviteError');
    if (errEl) {
      if (referralPermissionIssue) {
        errEl.textContent = 'ℹ️ 실시간 초대 기록(Firestore referrals 규칙)이 아직 게시되지 않아 지금은 이 브라우저에서만 초대가 기록돼요. 규칙을 게시하면 친구 초대 보상이 실시간으로 지급됩니다.';
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
        errEl.textContent = '';
      }
    }
  }

  function openInviteModal() {
    refreshInviteModal();
    var modal = $('#inviteModal');
    if (modal) modal.hidden = false;
    if (store && store.mode === 'firebase') pollFirebaseReferrals(true);
  }

  function closeInviteModal() {
    var modal = $('#inviteModal');
    if (modal) modal.hidden = true;
  }

  function handleCopyInvite() {
    var url = buildMyInviteUrl();
    copyText(url).then(function (ok) {
      if (ok) showToast('초대 링크를 복사했어요! 친구에게 보내보세요 🎉');
      else showToast('복사가 안 됐어요. 링크를 길게 눌러 직접 복사해 주세요.');
    });
  }

  // ──────────────────────────────────────────────── 👤 로그인 · 계정 UI
  function authBackend() {
    if (store && store.mode === 'firebase' && window.HumanAICloud && typeof window.HumanAICloud.hasAuth === 'function' && window.HumanAICloud.hasAuth()) {
      return window.HumanAICloud;
    }
    return window.HumanAIStore.LocalAuth;
  }

  function updateAuthButton() {
    var shortEl = $('#authBtnShort'), longEl = $('#authBtnLong'), btn = $('#authBtn');
    if (!shortEl || !longEl || !btn) return;
    var user = state.user;
    if (user && user.uid) {
      var code = user.userCode || Logic.userCodeFromUid(user.uid);
      shortEl.textContent = '👤 ' + code.slice(0, 7);
      longEl.textContent = '계정 · ' + code;
      btn.classList.add('is-signed');
      btn.title = '내 계정 (' + (user.alias || code) + ')';
    } else {
      shortEl.textContent = '로그인';
      longEl.textContent = '로그인';
      btn.classList.remove('is-signed');
      btn.title = '로그인 / 회원가입';
    }
  }

  function authField(labelText, inputEl, opt) {
    var f = el('div', { class: 'auth-field' });
    var lbl = el('label', { for: inputEl.id });
    lbl.appendChild(document.createTextNode(labelText));
    if (opt) lbl.appendChild(el('span', { class: 'opt', text: ' ' + opt }));
    f.appendChild(lbl);
    f.appendChild(inputEl);
    return f;
  }

  function authCheckbox(id, text) {
    var lbl = el('label', { class: 'auth-check' });
    lbl.appendChild(el('input', { id: id, type: 'checkbox', checked: 'checked' }));
    lbl.appendChild(document.createTextNode(text));
    return lbl;
  }

  function authGoogleBlock() {
    var frag = document.createDocumentFragment();
    frag.appendChild(el('div', { class: 'auth-divider', text: '또는' }));
    var gbtn = el('button', { id: 'googleSignInBtn', class: 'google-btn', type: 'button', 'data-action': 'auth-google' });
    gbtn.appendChild(el('span', { class: 'g-mark', 'aria-hidden': 'true', text: 'G' }));
    gbtn.appendChild(document.createTextNode('Google로 계속하기'));
    frag.appendChild(gbtn);
    return frag;
  }

  function renderAuthModal() {
    var body = $('#authBody');
    var title = $('#authTitle');
    if (!body) return;
    var user = state.user;

    // 로그인한 상태 → 내 계정 패널 (식별코드는 여기서만 보여준다)
    if (user && user.uid) {
      if (title) title.textContent = '👤 내 계정';
      body.textContent = '';
      var code = user.userCode || Logic.userCodeFromUid(user.uid);
      var box = el('div', { class: 'auth-account' });
      var codeBox = el('div', { class: 'auth-code-box' });
      var codeLeft = el('div');
      codeLeft.appendChild(el('span', { class: 'auth-code-label', text: '내 고유 식별코드 (비공개 · 비밀번호 찾기에 사용)' }));
      codeLeft.appendChild(el('strong', { class: 'auth-code-value', id: 'userCodeValue', text: code }));
      codeBox.appendChild(codeLeft);
      codeBox.appendChild(el('button', { id: 'copyUserCodeBtn', class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'copy-user-code' }, '📋 복사'));
      box.appendChild(codeBox);
      var rows = el('div', { class: 'auth-rows' });
      rows.appendChild(el('div', { class: 'auth-row' }, [el('span', {}, '닉네임'), el('strong', { id: 'authProfileAlias' }, user.alias || '—')]));
      rows.appendChild(el('div', { class: 'auth-row' }, [el('span', {}, '아이디'), el('strong', { id: 'authProfileUsername' }, user.username || '— (이메일로 로그인)')]));
      rows.appendChild(el('div', { class: 'auth-row' }, [el('span', {}, '이메일'), el('strong', { id: 'authProfileEmail' }, user.email || '—')]));
      var providerLabel = user.provider === 'google' ? 'Google 계정' : ((store && store.mode === 'firebase') ? '이메일 · 비밀번호' : '체험 모드 간이 계정');
      rows.appendChild(el('div', { class: 'auth-row' }, [el('span', {}, '로그인 방식'), el('strong', { id: 'authProfileProvider' }, providerLabel)]));
      rows.appendChild(el('div', { class: 'auth-row' }, [el('span', {}, '질문권'), el('strong', { id: 'authProfileTickets' }, Logic.normalizeTickets(state.tickets) + '장 🎟️')]));
      box.appendChild(rows);
      box.appendChild(el('p', { class: 'auth-note', text: '식별코드는 내 계정 확인과 비밀번호 찾기에만 쓰여요. 답장·피드 같은 공개 화면에는 절대 표시되지 않아요.' }));
      var actions = el('div', { class: 'auth-actions' });
      actions.appendChild(el('button', { id: 'authLogoutBtn', class: 'btn btn-ghost', type: 'button', 'data-action': 'auth-logout' }, '로그아웃'));
      actions.appendChild(el('button', { class: 'btn btn-primary', type: 'button', 'data-action': 'close-auth' }, '닫기'));
      box.appendChild(actions);
      body.appendChild(box);
      return;
    }

    var titles = { login: '👤 로그인', signup: '✨ 회원가입', reset: '🔑 비밀번호 찾기' };
    if (title) title.textContent = titles[authMode] || titles.login;
    body.textContent = '';

    var tabs = el('div', { class: 'auth-tabs', role: 'tablist' });
    [['login', '로그인'], ['signup', '회원가입'], ['reset', '비밀번호 찾기']].forEach(function (t) {
      tabs.appendChild(el('button', {
        class: 'auth-tab' + (authMode === t[0] ? ' is-active' : ''), type: 'button', role: 'tab',
        'data-action': 'auth-tab', 'data-mode': t[0], 'aria-selected': authMode === t[0] ? 'true' : 'false'
      }, t[1]));
    });
    body.appendChild(tabs);

    var form = el('div', { class: 'auth-form', id: 'authForm' });

    if (authMode === 'login') {
      form.appendChild(authField(Logic.LOGIN_INPUT_LABEL, el('input', {
        id: 'authLoginId', class: 'auth-input', type: 'text', placeholder: '아이디 또는 이메일',
        autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false'
      })));
      form.appendChild(authField('비밀번호', el('input', {
        id: 'authLoginPw', class: 'auth-input', type: 'password', placeholder: '비밀번호 (6자 이상)', autocomplete: 'current-password'
      })));
      form.appendChild(authCheckbox('authKeep', '로그인 유지'));
      form.appendChild(el('p', { id: 'authError', class: 'auth-error', role: 'alert', hidden: true }));
      form.appendChild(el('button', { id: 'authSubmit', class: 'btn btn-primary auth-submit', type: 'button', 'data-action': 'auth-submit' }, '로그인'));
      form.appendChild(authGoogleBlock());
      form.appendChild(el('p', { class: 'auth-hint', text: 'Google 계정으로도 1초 만에 시작할 수 있어요. 로그인하면 질문권·친구 초대 보상이 내 계정에 저장돼요.' }));
    } else if (authMode === 'signup') {
      form.appendChild(authField('닉네임', el('input', {
        id: 'authAlias', class: 'auth-input', type: 'text', maxlength: '12', placeholder: '답장에 표시될 알바명 (최대 12자)', autocomplete: 'nickname'
      })));
      form.appendChild(authField('아이디', el('input', {
        id: 'authUsername', class: 'auth-input', type: 'text', maxlength: '20', placeholder: '영문 소문자·숫자 3~20자 (없으면 이메일로 로그인)',
        autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false'
      }), '(선택)'));
      form.appendChild(authField('이메일', el('input', {
        id: 'authEmail', class: 'auth-input', type: 'email', placeholder: 'name@example.com', autocomplete: 'email', autocapitalize: 'none', spellcheck: 'false'
      })));
      form.appendChild(authField('비밀번호', el('input', {
        id: 'authPassword', class: 'auth-input', type: 'password', placeholder: '6자 이상', autocomplete: 'new-password'
      })));
      form.appendChild(authCheckbox('authKeepSignup', '로그인 유지'));
      form.appendChild(el('p', { id: 'authError', class: 'auth-error', role: 'alert', hidden: true }));
      form.appendChild(el('button', { id: 'authSubmit', class: 'btn btn-primary auth-submit', type: 'button', 'data-action': 'auth-submit' }, '회원가입'));
      form.appendChild(authGoogleBlock());
      if (authBackend() === window.HumanAIStore.LocalAuth) {
        form.appendChild(el('p', { class: 'auth-hint', id: 'authModeHint', text: '지금은 체험 모드라 이 브라우저에만 저장되는 간이 계정이에요. 실시간(Firebase) 모드에서는 실제 계정으로 저장돼요.' }));
      }
    } else {
      form.appendChild(authField('이메일 또는 식별코드', el('input', {
        id: 'authResetId', class: 'auth-input', type: 'text', placeholder: 'name@example.com 또는 HA-XXXX-XXXX',
        autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false'
      })));
      form.appendChild(el('p', { id: 'authMessage', class: 'auth-message', role: 'status', hidden: true }));
      form.appendChild(el('button', { id: 'authSubmit', class: 'btn btn-primary auth-submit', type: 'button', 'data-action': 'auth-submit' }, '재설정 메일 받기'));
      form.appendChild(el('p', { class: 'auth-hint', text: '이메일을 넣으면 가입한 이메일로 재설정 메일을 보내요. 식별코드(HA-XXXX-XXXX)를 넣으면 가입 이메일을 화면에 표시하지 않고 바로 보내 줘요.' }));
    }
    body.appendChild(form);
  }

  function openAuthModal() {
    authMode = state.user && state.user.uid ? 'account' : 'login';
    renderAuthModal();
    var modal = $('#authModal');
    if (modal) modal.hidden = false;
  }

  function closeAuthModal() {
    var modal = $('#authModal');
    if (modal) modal.hidden = true;
  }

  function setAuthError(msg) {
    var e = $('#authError');
    if (!e) return;
    e.textContent = msg || '';
    e.hidden = !msg;
  }

  function setAuthMessage(msg, isError) {
    var e = $('#authMessage');
    if (!e) return;
    e.textContent = msg || '';
    e.hidden = !msg;
    e.classList.toggle('is-error', !!isError);
  }

  function setAuthBusyUI(busy) {
    ['#authSubmit', '#googleSignInBtn'].forEach(function (sel) {
      var b = $(sel);
      if (b) b.disabled = !!busy;
    });
  }

  function onAuthSuccess(msg) {
    state = store.getState();
    if (state.user && state.user.alias) Shared.setAlias(state.user.alias);
    lastTickets = Logic.normalizeTickets(state.tickets);
    syncAdminBonus();
    lastAuthSig = state.user ? (state.user.uid + '|' + state.user.alias) : 'anon';
    renderAll();
    updateAuthButton();
    renderAuthModal();
    showToast(msg);
  }

  function handleAuthSubmit() {
    if (authBusy) return;
    var backend = authBackend();
    var fail = function (msg) { setAuthError(msg); if (msg) showToast(msg); };
    var catchErr = function (label) {
      return function () { authBusy = false; setAuthBusyUI(false); fail(label); };
    };

    if (authMode === 'login') {
      var idEl = $('#authLoginId'), pwEl = $('#authLoginPw'), keepEl = $('#authKeep');
      var id = idEl ? idEl.value : '';
      var pw = pwEl ? pwEl.value : '';
      var keep = keepEl ? keepEl.checked : true;
      if (!String(id).trim()) return fail('아이디 또는 이메일을 입력해 주세요.');
      if (String(pw).length < Logic.MIN_PASSWORD_LENGTH) return fail('비밀번호는 6자 이상으로 입력해 주세요.');
      authBusy = true; setAuthBusyUI(true); setAuthError('');
      Promise.resolve(backend.signIn(id, pw, keep)).then(function (res) {
        authBusy = false; setAuthBusyUI(false);
        if (!res || !res.ok) { fail((res && res.message) || '로그인에 실패했어요.'); return; }
        onAuthSuccess((res.user && res.user.alias ? res.user.alias + '님, ' : '') + '로그인되었어요! 👋');
      }).catch(catchErr('로그인 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.'));
      return;
    }

    if (authMode === 'signup') {
      var input = {
        alias: $('#authAlias') ? $('#authAlias').value : '',
        username: $('#authUsername') ? $('#authUsername').value : '',
        email: $('#authEmail') ? $('#authEmail').value : '',
        password: $('#authPassword') ? $('#authPassword').value : '',
        keepLoggedIn: $('#authKeepSignup') ? $('#authKeepSignup').checked : true
      };
      var v = Logic.validateSignup(input);
      if (!v.ok) return fail(v.error);
      authBusy = true; setAuthBusyUI(true); setAuthError('');
      Promise.resolve(backend.signUp(input)).then(function (res) {
        authBusy = false; setAuthBusyUI(false);
        if (!res || !res.ok) { fail((res && res.message) || '회원가입에 실패했어요.'); return; }
        onAuthSuccess((res.user && res.user.alias ? res.user.alias + '님, ' : '') + '회원가입 완료! 환영해요 🎉');
      }).catch(catchErr('회원가입 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.'));
      return;
    }

    if (authMode === 'reset') {
      var rid = $('#authResetId') ? $('#authResetId').value : '';
      authBusy = true; setAuthBusyUI(true); setAuthMessage('', false);
      Promise.resolve(backend.resetPassword(rid)).then(function (res) {
        authBusy = false; setAuthBusyUI(false);
        setAuthMessage((res && res.message) || '요청을 처리하지 못했어요.', !res || !res.ok);
      }).catch(catchErr('비밀번호 재설정 요청 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.'));
    }
  }

  function handleGoogleSignIn() {
    if (authBusy) return;
    var backend = authBackend();
    var fail = function (msg) { setAuthError(msg); showToast(msg); };
    if (typeof backend.signInWithGoogle !== 'function') {
      fail('지금은 Google 로그인을 사용할 수 없어요. (체험 모드에서는 이메일 간이 계정을 이용해 주세요)');
      return;
    }
    var keepEl = $('#authKeep') || $('#authKeepSignup');
    var keep = keepEl ? keepEl.checked : true;
    authBusy = true; setAuthBusyUI(true); setAuthError('');
    Promise.resolve(backend.signInWithGoogle(keep)).then(function (res) {
      authBusy = false; setAuthBusyUI(false);
      if (!res || !res.ok) { fail((res && res.message) || 'Google 로그인에 실패했어요.'); return; }
      onAuthSuccess((res.user && res.user.alias ? res.user.alias + '님, ' : '') + 'Google 계정으로 로그인되었어요! 👋');
    }).catch(function () { authBusy = false; setAuthBusyUI(false); fail('Google 로그인 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요. (팝업이 차단됐다면 브라우저에서 팝업을 허용해 주세요)'); });
  }

  function handleAuthLogout() {
    var backend = authBackend();
    return Promise.resolve(backend.signOut()).then(function () {
      state = store.getState();
      lastTickets = Logic.normalizeTickets(state.tickets);
      lastAuthSig = 'anon';
      renderAll();
      updateAuthButton();
      closeAuthModal();
      showToast('로그아웃했어요. 다음에 또 만나요! 👋');
    }).catch(function () { showToast('로그아웃하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  function handleCopyUserCode() {
    var code = state.user ? (state.user.userCode || Logic.userCodeFromUid(state.user.uid)) : '';
    if (!code) return;
    copyText(code).then(function (ok) {
      if (ok) showToast('식별코드를 복사했어요! 📋');
      else showToast('복사가 안 됐어요. 코드를 길게 눌러 직접 복사해 주세요.');
    });
  }

  // ──────────────────────────────────────────────── 투표 · 공유 · 신고
  function handleVote(qid, type) {
    return store.vote(qid, type).then(function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || '투표를 반영하지 못했어요. 잠시 후 다시 시도해 주세요.');
        return;
      }
      if (res.myVote === 'fooled') showToast('속았다 🤖 표를 남겼어요!');
      else if (res.myVote === 'human') showToast('사람 같다 🧑 표를 남겼어요!');
      else showToast('투표를 취소했어요.');
    });
  }

  function copyText(text) {
    return new Promise(function (resolve) {
      function fallback() {
        try {
          var ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          var ok = false;
          try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
          ta.remove();
          resolve(ok);
        } catch (e) { resolve(false); }
      }
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { resolve(true); }).catch(fallback);
          return;
        }
      } catch (e) { /* fallthrough */ }
      fallback();
    });
  }

  function handleShare(qid) {
    var q = findQuestion(qid);
    if (!q || !q.reply) return;
    var text = Logic.buildShareText(q) + '\n' + Logic.buildShareUrl();
    copyText(text).then(function (ok) {
      if (ok) showToast('공유 문구를 복사했어요! 📋');
      else showToast('복사가 안 됐어요. 길게 눌러 직접 복사해 주세요.');
    });
  }

  function openReport(targetType, qid) {
    var q = findQuestion(qid);
    if (!q) return;
    reportTarget = { type: targetType, id: qid };
    reportReason = null;
    var preview = '';
    if (targetType === 'reply' && q.reply) preview = 'A. ' + q.reply.text;
    else preview = 'Q. ' + q.text;
    if (preview.length > 120) preview = preview.slice(0, 120) + '…';
    $('#reportPreview').textContent = preview;
    var reasonsBox = $('#reportReasons');
    reasonsBox.textContent = '';
    Logic.REPORT_REASONS.forEach(function (reason) {
      reasonsBox.appendChild(el('button', { class: 'report-reason', type: 'button', 'data-action': 'report-reason', 'data-reason': reason }, reason));
    });
    $('#reportSubmit').disabled = true;
    $('#reportModal').hidden = false;
  }

  function closeReport() {
    $('#reportModal').hidden = true;
    reportTarget = null;
    reportReason = null;
  }

  function selectReportReason(reason) {
    reportReason = reason;
    $all('.report-reason').forEach(function (b) {
      b.classList.toggle('is-selected', b.getAttribute('data-reason') === reason);
    });
    $('#reportSubmit').disabled = !reportReason;
  }

  function submitReport() {
    if (!reportTarget || !reportReason) return;
    var target = reportTarget;
    var reason = reportReason;
    return store.report(target.type, target.id, reason).then(function (res) {
      if (!res || !res.ok) {
        showToast((res && res.message) || '신고를 접수하지 못했어요. 잠시 후 다시 시도해 주세요.');
        return;
      }
      closeReport();
      showToast('신고가 접수되었어요. 꼼꼼히 검토할게요. 🚨');
    });
  }

  // ──────────────────────────────────────────────── 🛡️ 관리자 (phjnsa0412@gmail.com 전용)
  function updateAdminUI() {
    var admin = Logic.isAdminUser(state.user);
    var btn = $('#adminBtn');
    if (btn) btn.hidden = !admin;
    if (!admin) {
      adminUnlocked = false; adminConfig = null; adminReports = null; adminUsers = null; adminError = ''; adminPassError = '';
      adminNoticeDraft = null; adminMaintDraft = null;
      var am = $('#adminModal');
      if (am && !am.hidden) am.hidden = true;
    }
    // 📢 상단 공지 한 줄 배너 (모든 방문자)
    var noticeText = Logic.noticeBannerText(state.status);
    var nb = $('#noticeBanner'), nt = $('#noticeBannerText');
    if (nb && nt) { nt.textContent = noticeText; nb.hidden = !noticeText; }
    // 🛠️ 점검 모드 — 방문자는 전체 화면 오버레이 · 관리자는 상단 리본
    var st = Logic.normalizeSiteStatus(state.status);
    var showOverlay = Logic.maintenanceOverlayVisible(st, admin);
    var overlay = $('#maintenanceOverlay');
    if (overlay) overlay.hidden = !showOverlay;
    document.body.classList.toggle('is-maintenance-locked', showOverlay);
    var mMsg = $('#maintenanceMessage');
    if (mMsg) mMsg.textContent = Logic.maintenanceMessageText(st);
    var ribbon = $('#maintenanceRibbon');
    if (ribbon) ribbon.hidden = !(admin && st.maintenance === true);
  }

  // users/{uid} 의 bonusTickets · bonusNonce 를 질문권에 반영 (관리자 +2/+5 지급 · 초기화)
  function syncAdminBonus() {
    var uid = state.user && state.user.uid;
    var doc = state.bonus;
    if (!uid || !doc) return;
    var applied = Shared.getBonusApplied(uid);
    var prevTickets = Logic.normalizeTickets(state.tickets);
    var res = Logic.computeBonusSync(applied, doc, prevTickets);
    if (res.reason === 'none' || res.reason === 'already_applied') return;
    if (!applied || !res.applied || applied.nonce !== res.applied.nonce) Shared.setBonusApplied(uid, res.applied);
    if (!res.changed) return;
    var tickets = Shared.setTickets(res.tickets);
    state.tickets = tickets;
    lastTickets = Logic.normalizeTickets(tickets);
    bumpTicketBadge();
    if (res.reason === 'reset') showToast('🎟️ 질문권이 관리자에 의해 초기화됐어요 (기본 2장)');
    else if (res.tickets > prevTickets) showToast('🎟️ 관리자 질문권 보너스 +' + (res.tickets - prevTickets) + '장이 충전됐어요!');
  }

  function closeAdminModal() {
    var modal = $('#adminModal');
    if (modal) modal.hidden = true;
  }

  function openAdminModal() {
    if (!Logic.isAdminUser(state.user)) { showToast('관리자 계정에서만 사용할 수 있어요.'); return; }
    var modal = $('#adminModal');
    if (!modal) return;
    modal.hidden = false;
    adminError = '';
    adminPassError = '';
    adminNoticeDraft = null;
    adminMaintDraft = null;
    loadAdminGate();
  }

  function renderAdminRulesNotice(body) {
    var notice = el('div', { class: 'admin-rules-notice', id: 'adminRulesNotice', role: 'alert' });
    notice.appendChild(el('strong', { text: '⚠️ Firestore 보안 규칙을 게시해 주세요' }));
    notice.appendChild(el('p', { text: adminError }));
    notice.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'admin-reload' }, '🔄 다시 시도'));
    body.appendChild(notice);
  }

  function loadAdminGate() {
    if (!Logic.isAdminUser(state.user)) { adminUnlocked = false; renderAdmin(); return Promise.resolve(); }
    adminBusy = true;
    adminError = '';
    renderAdmin();
    return Promise.resolve(store.adminGetConfig()).then(function (res) {
      adminBusy = false;
      if (!res || !res.ok) {
        adminConfig = null;
        adminError = (res && res.message) || '관리자 설정을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
        renderAdmin();
        return;
      }
      adminConfig = res.config || Logic.normalizeAdminConfig(null);
      if (adminUnlocked) loadAdminData(); else renderAdmin();
    }).catch(function () {
      adminBusy = false;
      adminConfig = null;
      adminError = '관리자 설정을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
      renderAdmin();
    });
  }

  function enterAdminDashboard() {
    adminUnlocked = true;
    adminTab = 'reports';
    adminReports = null;
    adminUsers = null;
    adminError = '';
    renderAdmin();
    return loadAdminData();
  }

  function loadAdminData() {
    if (!adminUnlocked) return Promise.resolve();
    adminBusy = true;
    adminError = '';
    renderAdmin();
    var reportTask = Promise.resolve(store.adminFetchReports()).then(function (res) {
      if (res && res.ok) adminReports = res.reports || [];
      else { adminReports = []; if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = res.message || adminError; }
    }).catch(function () { adminReports = []; });
    var userTask = Promise.resolve(store.adminFetchUsers()).then(function (res) {
      if (res && res.ok) adminUsers = res.users || [];
      else { adminUsers = []; if (res && res.code === 'permission' && !adminError) adminError = res.message || ''; }
    }).catch(function () { adminUsers = []; });
    return Promise.all([reportTask, userTask]).then(function () {
      adminBusy = false;
      renderAdmin();
    });
  }

  function handleAdminPassSetup() {
    if (adminBusy) return;
    var a = $('#adminPassNew'), b = $('#adminPassConfirm');
    var pw = a ? a.value : '';
    var pw2 = b ? b.value : '';
    var v = Logic.validateAdminPassword(pw);
    if (!v.ok) { adminPassError = v.error; renderAdmin(); return; }
    if (pw !== pw2) { adminPassError = '2차 비밀번호가 서로 달라요. 다시 확인해 주세요.'; renderAdmin(); return; }
    var cfg = Logic.buildAdminConfig(pw, Logic.generateAdminSalt(), Date.now(), (state.user && state.user.email) || '');
    adminBusy = true; adminPassError = '';
    renderAdmin();
    Promise.resolve(store.adminSetConfig(cfg)).then(function (res) {
      adminBusy = false;
      if (!res || !res.ok) {
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = res.message || '2차 비밀번호를 저장하지 못했어요.';
        else adminPassError = (res && res.message) || '2차 비밀번호를 저장하지 못했어요.';
        renderAdmin();
        return;
      }
      adminConfig = res.config || Logic.normalizeAdminConfig(cfg);
      showToast('관리자 2차 비밀번호를 설정했어요 🔐');
      enterAdminDashboard();
    }).catch(function () {
      adminBusy = false;
      adminPassError = '2차 비밀번호를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.';
      renderAdmin();
    });
  }

  function handleAdminPassVerify() {
    if (adminBusy) return;
    var inp = $('#adminPassInput');
    var pw = inp ? inp.value : '';
    if (!pw) { adminPassError = '2차 비밀번호를 입력해 주세요.'; renderAdmin(); return; }
    if (!Logic.verifyAdminPassword(pw, adminConfig)) {
      adminPassError = '2차 비밀번호가 맞지 않아요.';
      renderAdmin();
      return;
    }
    adminPassError = '';
    showToast('관리자 화면이 열렸어요 🛡️');
    enterAdminDashboard();
  }

  function renderAdminLock(body) {
    var configured = !!(adminConfig && adminConfig.configured);
    var box = el('div', { class: 'admin-lock', id: 'adminLock' });
    box.appendChild(el('div', { class: 'admin-lock-icon', 'aria-hidden': 'true', text: '🔐' }));
    if (adminBusy) {
      box.appendChild(el('p', { class: 'admin-lock-sub', text: '불러오는 중...' }));
    } else if (!configured) {
      box.appendChild(el('h4', { class: 'admin-lock-title', text: '관리자 2차 비밀번호 설정' }));
      box.appendChild(el('p', { class: 'admin-lock-sub', text: '처음 들어왔어요. 2차 비밀번호를 설정하면 다음부터 관리자 화면을 이 비밀번호로 잠글 수 있어요. (솔트 + SHA-256 해시로만 저장되고 평문은 저장하지 않아요.)' }));
      box.appendChild(el('input', { id: 'adminPassNew', class: 'auth-input', type: 'password', placeholder: '2차 비밀번호 (4자 이상)', autocomplete: 'new-password', 'aria-label': '2차 비밀번호 새로 설정' }));
      box.appendChild(el('input', { id: 'adminPassConfirm', class: 'auth-input', type: 'password', placeholder: '2차 비밀번호 확인', autocomplete: 'new-password', 'aria-label': '2차 비밀번호 확인' }));
      box.appendChild(el('p', { id: 'adminPassError', class: 'auth-error', role: 'alert', text: adminPassError || '', hidden: adminPassError ? null : 'hidden' }));
      box.appendChild(el('button', { id: 'adminPassSetupBtn', class: 'btn btn-primary admin-pass-btn', type: 'button', 'data-action': 'admin-pass-setup' }, '🔐 설정하고 들어가기'));
    } else {
      box.appendChild(el('h4', { class: 'admin-lock-title', text: '관리자 2차 비밀번호' }));
      box.appendChild(el('p', { class: 'admin-lock-sub', text: '관리자 화면을 열려면 2차 비밀번호를 입력해 주세요.' }));
      box.appendChild(el('input', { id: 'adminPassInput', class: 'auth-input', type: 'password', placeholder: '2차 비밀번호', autocomplete: 'off', 'aria-label': '2차 비밀번호' }));
      box.appendChild(el('p', { id: 'adminPassError', class: 'auth-error', role: 'alert', text: adminPassError || '', hidden: adminPassError ? null : 'hidden' }));
      box.appendChild(el('button', { id: 'adminPassVerifyBtn', class: 'btn btn-primary admin-pass-btn', type: 'button', 'data-action': 'admin-pass-verify' }, '🔓 확인'));
      box.appendChild(el('p', { class: 'admin-lock-hint', text: '2차 비밀번호를 잊었다면 Firebase Console → Firestore → siteConfig/admin 문서를 삭제하면 다시 설정할 수 있어요.' }));
    }
    body.appendChild(box);
  }

  function renderAdminReports(box) {
    if (adminReports == null) { box.appendChild(el('p', { class: 'admin-empty', text: adminBusy ? '불러오는 중...' : '신고 목록을 불러오지 못했어요.' })); return; }
    if (!adminReports.length) { box.appendChild(el('div', { class: 'admin-empty', id: 'adminReportsEmpty', text: '접수된 신고가 없어요 🎉' })); return; }
    var list = el('div', { class: 'admin-report-list', id: 'adminReportList' });
    adminReports.forEach(function (r) {
      var prev = Logic.reportPreviewText(r, state.questions);
      var card = el('article', { class: 'admin-report-card', 'data-report-id': r.id, 'data-qid': r.targetId, 'data-target-type': r.targetType });
      var top = el('div', { class: 'admin-report-top' });
      top.appendChild(el('span', { class: 'admin-badge ' + (r.targetType === 'reply' ? 'is-reply' : 'is-question'), text: r.targetType === 'reply' ? '답장 신고' : '질문 신고' }));
      top.appendChild(el('span', { class: 'admin-reason', text: '사유: ' + r.reason }));
      top.appendChild(el('span', { class: 'admin-time', text: Logic.formatRelative(r.createdAt, Date.now()) }));
      card.appendChild(top);
      card.appendChild(el('p', { class: 'admin-report-preview', text: prev.text }));
      var acts = el('div', { class: 'admin-report-actions' });
      acts.appendChild(el('button', { class: 'btn btn-small btn-danger', type: 'button', 'data-action': 'admin-delete-question', 'data-qid': r.targetId, 'data-from': 'report' }, '🗑 문제 글 삭제'));
      acts.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'admin-resolve-report', 'data-rid': r.id }, '✅ 신고 처리 완료'));
      card.appendChild(acts);
      list.appendChild(card);
    });
    box.appendChild(list);
  }

  function renderAdminQuestions(box) {
    var all = (state.questions || []).slice().sort(function (a, b) { return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0); });
    box.appendChild(el('p', { class: 'admin-hint', text: '질문 ' + all.length + '개 · 대기 중·답장 완료 질문 모두 바로 삭제할 수 있어요. (삭제하면 되돌릴 수 없어요)' }));
    if (!all.length) { box.appendChild(el('div', { class: 'admin-empty', text: '질문이 없어요.' })); return; }
    var list = el('div', { class: 'admin-q-list', id: 'adminQuestionList' });
    all.forEach(function (q) {
      var card = el('article', { class: 'admin-q-card', 'data-qid': q.id, 'data-status': q.status });
      var top = el('div', { class: 'admin-q-top' });
      top.appendChild(el('span', { class: 'admin-badge ' + (q.status === 'answered' ? 'is-answered' : 'is-waiting'), text: q.status === 'answered' ? '답장 완료' : '대기 중' }));
      top.appendChild(el('span', { class: 'admin-time', text: Logic.formatRelative(q.createdAt, Date.now()) }));
      card.appendChild(top);
      card.appendChild(el('p', { class: 'admin-q-text', text: 'Q. ' + q.text }));
      if (q.reply) card.appendChild(el('p', { class: 'admin-a-text', text: 'A. ' + q.reply.text }));
      var acts = el('div', { class: 'admin-report-actions' });
      acts.appendChild(el('button', { class: 'btn btn-small btn-danger', type: 'button', 'data-action': 'admin-delete-question', 'data-qid': q.id, 'data-from': 'panel' }, '🗑 삭제'));
      card.appendChild(acts);
      list.appendChild(card);
    });
    box.appendChild(list);
  }

  function renderAdminSite(box) {
    var st = Logic.normalizeSiteStatus(state.status);
    if (!adminNoticeDraft) adminNoticeDraft = { text: st.notice, enabled: st.noticeEnabled };
    if (!adminMaintDraft) adminMaintDraft = { maintenance: st.maintenance, message: st.maintenanceMessage };

    var noticeCard = el('section', { class: 'admin-section', id: 'adminNoticeSection' });
    noticeCard.appendChild(el('h4', { class: 'admin-section-title', text: '📢 공지 한 줄 배너 (siteConfig/status)' }));
    noticeCard.appendChild(el('p', { class: 'admin-hint', text: '켜면 채팅·피드 위 상단에 모든 방문자에게 한 줄 배너가 보여요.' }));
    var noticeSwitch = el('label', { class: 'admin-switch' });
    var noticeChk = el('input', { id: 'adminNoticeEnabled', type: 'checkbox', 'data-admin-field': 'noticeEnabled' });
    noticeChk.checked = !!adminNoticeDraft.enabled;
    noticeSwitch.appendChild(noticeChk);
    noticeSwitch.appendChild(el('span', { id: 'adminNoticeSwitchLabel', text: adminNoticeDraft.enabled ? '배너 켜짐 ON' : '배너 꺼짐 OFF' }));
    noticeCard.appendChild(noticeSwitch);
    var noticeInput = el('input', {
      id: 'adminNoticeInput', class: 'auth-input', type: 'text', maxlength: String(Logic.SITE_NOTICE_MAX),
      placeholder: '예: 이번 주말 서버 점검 예정!', 'aria-label': '공지 배너 문구'
    });
    noticeInput.value = adminNoticeDraft.text || '';
    noticeCard.appendChild(noticeInput);
    noticeCard.appendChild(el('div', { class: 'admin-field-meta' }, [
      el('span', { id: 'adminNoticeCount', class: 'char-count', text: Logic.charLength(adminNoticeDraft.text || '') + '/' + Logic.SITE_NOTICE_MAX })
    ]));
    noticeCard.appendChild(el('button', { id: 'adminSaveNoticeBtn', class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'admin-save-notice' }, '💾 공지 배너 저장'));
    box.appendChild(noticeCard);

    var maintCard = el('section', { class: 'admin-section', id: 'adminMaintSection' });
    maintCard.appendChild(el('h4', { class: 'admin-section-title', text: '🛠️ 점검 모드 (siteConfig/status.maintenance)' }));
    maintCard.appendChild(el('p', { class: 'admin-hint', text: '켜면 관리자가 아닌 방문자는 전체 화면 점검 안내만 보게 돼요. 관리자는 그대로 이용할 수 있어요.' }));
    var maintSwitch = el('label', { class: 'admin-switch' });
    var maintChk = el('input', { id: 'adminMaintEnabled', type: 'checkbox', 'data-admin-field': 'maintenance' });
    maintChk.checked = !!adminMaintDraft.maintenance;
    maintSwitch.appendChild(maintChk);
    maintSwitch.appendChild(el('span', { id: 'adminMaintSwitchLabel', text: adminMaintDraft.maintenance ? '점검 모드 ON' : '점검 모드 OFF' }));
    maintCard.appendChild(maintSwitch);
    var maintInput = el('input', {
      id: 'adminMaintInput', class: 'auth-input', type: 'text', maxlength: String(Logic.SITE_MAINTENANCE_MAX),
      placeholder: '점검 중입니다', 'aria-label': '점검 안내 문구'
    });
    maintInput.value = adminMaintDraft.message || '';
    maintCard.appendChild(maintInput);
    maintCard.appendChild(el('div', { class: 'admin-field-meta' }, [
      el('span', { id: 'adminMaintCount', class: 'char-count', text: Logic.charLength(adminMaintDraft.message || '') + '/' + Logic.SITE_MAINTENANCE_MAX })
    ]));
    maintCard.appendChild(el('button', { id: 'adminSaveMaintBtn', class: 'btn btn-small btn-primary', type: 'button', 'data-action': 'admin-save-maintenance' }, '💾 점검 설정 저장'));
    box.appendChild(maintCard);
  }

  function renderAdminUsers(box) {
    if (adminUsers == null) { box.appendChild(el('p', { class: 'admin-empty', text: adminBusy ? '불러오는 중...' : '사용자 목록을 불러오지 못했어요.' })); return; }
    box.appendChild(el('p', { class: 'admin-hint', text: '질문권을 지급하면 해당 사용자의 다음 접속(또는 즉시) 때 bonusTickets 만큼 충전돼요. (최대 10장 · 초기화는 기본 2장으로)' }));
    if (!adminUsers.length) { box.appendChild(el('div', { class: 'admin-empty', id: 'adminUsersEmpty', text: '가입한 사용자가 없어요.' })); return; }
    var list = el('div', { class: 'admin-user-list', id: 'adminUserList' });
    adminUsers.forEach(function (u) {
      var row = el('article', { class: 'admin-user-row', 'data-uid': u.uid });
      var info = el('div', { class: 'admin-user-info' });
      info.appendChild(el('strong', { class: 'admin-user-alias', text: u.alias || '알바' }));
      info.appendChild(el('span', { class: 'admin-user-meta', text: (u.email || '이메일 없음') + (u.username ? ' · @' + u.username : '') + ' · ' + (u.provider === 'google' ? 'Google' : u.provider === 'local' ? '체험 계정' : '이메일') }));
      info.appendChild(el('span', { class: 'admin-user-bonus', 'data-bonus': String(u.bonusTickets || 0), text: '🎟️ 보너스 ' + (u.bonusTickets || 0) + '장' }));
      row.appendChild(info);
      var acts = el('div', { class: 'admin-user-actions' });
      acts.appendChild(el('button', { class: 'btn btn-small btn-soft', type: 'button', 'data-action': 'admin-grant', 'data-uid': u.uid, 'data-amount': '2' }, '+2'));
      acts.appendChild(el('button', { class: 'btn btn-small btn-soft', type: 'button', 'data-action': 'admin-grant', 'data-uid': u.uid, 'data-amount': '5' }, '+5'));
      acts.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'admin-grant', 'data-uid': u.uid, 'data-amount': '0' }, '초기화'));
      row.appendChild(acts);
      list.appendChild(row);
    });
    box.appendChild(list);
  }

  function renderAdmin() {
    var body = $('#adminBody');
    if (!body) return;
    body.textContent = '';
    if (!Logic.isAdminUser(state.user)) {
      body.appendChild(el('p', { class: 'admin-empty', text: '관리자 계정으로 로그인했을 때만 사용할 수 있어요.' }));
      return;
    }
    if (adminError && !adminUnlocked) { renderAdminRulesNotice(body); return; }
    if (!adminUnlocked) { renderAdminLock(body); return; }

    var top = el('div', { class: 'admin-top' });
    top.appendChild(el('span', { class: 'admin-who', text: '🛡️ ' + ((state.user && state.user.email) || '') }));
    top.appendChild(el('span', { class: 'admin-mode-chip', text: (store && store.mode === 'firebase') ? '실시간 · LIVE' : '체험 모드 · 로컬' }));
    var right = el('div', { class: 'admin-top-actions' });
    right.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'admin-refresh', id: 'adminRefreshBtn' }, '🔄 새로고침'));
    right.appendChild(el('button', { class: 'btn btn-small btn-ghost', type: 'button', 'data-action': 'admin-lock', id: 'adminLockBtn' }, '🔒 잠금'));
    top.appendChild(right);
    body.appendChild(top);

    if (adminError) {
      var warn = el('div', { class: 'admin-rules-notice', id: 'adminRulesNotice', role: 'alert' });
      warn.appendChild(el('strong', { text: '⚠️ 관리자 기능 일부를 불러오지 못했어요' }));
      warn.appendChild(el('p', { text: adminError }));
      body.appendChild(warn);
    }

    var tabs = el('div', { class: 'admin-tabs', role: 'tablist', 'aria-label': '관리자 메뉴' });
    [['reports', '🚨 신고 확인'], ['questions', '🗑 질문/답장'], ['site', '📢 공지·점검'], ['users', '🎟️ 질문권']].forEach(function (t) {
      tabs.appendChild(el('button', {
        class: 'admin-tab' + (adminTab === t[0] ? ' is-active' : ''), type: 'button', role: 'tab',
        'data-action': 'admin-tab', 'data-tab': t[0], 'aria-selected': adminTab === t[0] ? 'true' : 'false'
      }, t[1]));
    });
    body.appendChild(tabs);

    var content = el('div', { class: 'admin-content', id: 'adminContent', 'data-tab': adminTab });
    if (adminBusy && adminReports == null && adminUsers == null) {
      content.appendChild(el('p', { class: 'admin-empty', text: '불러오는 중...' }));
    } else if (adminTab === 'reports') renderAdminReports(content);
    else if (adminTab === 'questions') renderAdminQuestions(content);
    else if (adminTab === 'site') renderAdminSite(content);
    else renderAdminUsers(content);
    body.appendChild(content);
  }

  function handleAdminSaveNotice() {
    var st = Logic.normalizeSiteStatus(state.status);
    var draft = adminNoticeDraft || { text: st.notice, enabled: st.noticeEnabled };
    var built = Logic.buildSiteStatus({
      notice: draft.text, noticeEnabled: draft.enabled,
      maintenance: st.maintenance, maintenanceMessage: st.maintenanceMessage
    }, Date.now());
    if (!built.ok) { showToast(built.error); return Promise.resolve(); }
    return Promise.resolve(store.adminSaveSiteStatus(built.status)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '공지 배너를 저장하지 못했어요.';
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = msg;
        showToast(msg);
        renderAdmin();
        return;
      }
      adminNoticeDraft = null;
      state.status = res.status || built.status;
      showToast(Logic.noticeBannerText(state.status) ? '📢 공지 배너를 켰어요!' : '📢 공지 배너를 껐어요.');
      updateAdminUI();
      renderAdmin();
    }).catch(function () { showToast('공지 배너를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  function handleAdminSaveMaintenance() {
    var st = Logic.normalizeSiteStatus(state.status);
    var draft = adminMaintDraft || { maintenance: st.maintenance, message: st.maintenanceMessage };
    var built = Logic.buildSiteStatus({
      notice: st.notice, noticeEnabled: st.noticeEnabled,
      maintenance: draft.maintenance, maintenanceMessage: draft.message
    }, Date.now());
    if (!built.ok) { showToast(built.error); return Promise.resolve(); }
    return Promise.resolve(store.adminSaveSiteStatus(built.status)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '점검 설정을 저장하지 못했어요.';
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = msg;
        showToast(msg);
        renderAdmin();
        return;
      }
      adminMaintDraft = null;
      state.status = res.status || built.status;
      showToast(built.status.maintenance ? '🛠️ 점검 모드를 켰어요!' : '🛠️ 점검 모드를 껐어요!');
      updateAdminUI();
      renderAdmin();
    }).catch(function () { showToast('점검 설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  function handleAdminResolveReport(rid) {
    Promise.resolve(store.adminDeleteReport(rid)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '신고를 처리하지 못했어요.';
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = msg;
        showToast(msg);
        renderAdmin();
        return;
      }
      adminReports = (adminReports || []).filter(function (r) { return r.id !== rid; });
      showToast('신고 처리 완료 ✅');
      renderAdmin();
    }).catch(function () { showToast('신고를 처리하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  function handleAdminDeleteQuestion(qid, from) {
    if (!Logic.isAdminUser(state.user)) { showToast('관리자만 삭제할 수 있어요.'); return; }
    if (!window.confirm('이 질문을 삭제할까요? 삭제하면 되돌릴 수 없어요.')) return;
    Promise.resolve(store.deleteQuestion(qid)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '삭제하지 못했어요. 잠시 후 다시 시도해 주세요.';
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = msg;
        showToast(msg);
        if (!$('#adminModal').hidden) renderAdmin();
        return;
      }
      delete drafts[qid];
      showToast('질문을 삭제했어요 🗑️');
      if (adminUnlocked && !$('#adminModal').hidden) loadAdminData();
    }).catch(function () { showToast('삭제하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  function handleAdminGrant(uid, amount) {
    var add = Math.floor(Number(amount) || 0);
    if (add <= 0 && !window.confirm('이 사용자의 질문권을 기본 2장으로 초기화할까요?')) return Promise.resolve();
    return Promise.resolve(store.adminGrantBonus(uid, add)).then(function (res) {
      if (!res || !res.ok) {
        var msg = (res && res.message) || '질문권을 지급하지 못했어요.';
        if (res && (res.code === 'permission' || res.code === 'forbidden')) adminError = msg;
        showToast(msg);
        renderAdmin();
        return;
      }
      showToast(add > 0 ? ('🎟️ 질문권 +' + add + '장을 지급했어요!') : '🎟️ 질문권을 초기화했어요 (기본 2장)');
      return Promise.resolve(store.adminFetchUsers()).then(function (r) {
        if (r && r.ok) adminUsers = r.users || [];
        renderAdmin();
        renderAll();
      });
    }).catch(function () { showToast('질문권을 지급하지 못했어요. 잠시 후 다시 시도해 주세요.'); });
  }

  // ──────────────────────────────────────────────── 이벤트
  function onClick(ev) {
    var target = ev.target;
    if (!(target instanceof Element)) return;

    var tab = target.closest('.tab');
    if (tab) { switchView(tab.getAttribute('data-view')); return; }

    if (target.closest('#themeToggle')) { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'); return; }
    if (target.closest('#liveRetryBtn')) { try { window.location.reload(); } catch (e) { /* ignore */ } return; }
    if (target.closest('#inviteBtn') || target.closest('#ticketBadge')) { openInviteModal(); return; }
    if (target.closest('#authBtn')) { openAuthModal(); return; }
    if (target.closest('#adminBtn')) { openAdminModal(); return; }
    if (target.closest('#maintenanceAdminLogin')) { openAuthModal(); return; }
    if (target.closest('#goAnswerBtn') || target.closest('#goAnswerFromBanner')) { switchView('answer'); return; }

    var chip = target.closest('.prompt-chip');
    if (chip) {
      var text = chip.getAttribute('data-prompt') || '';
      var input = $('#questionInput');
      if (input) input.value = text;
      updateQuestionCount();
      submitQuestion(text);
      return;
    }

    var sortBtn = target.closest('.sort-btn');
    if (sortBtn) { sortMode = sortBtn.getAttribute('data-sort') || 'latest'; renderFeed(); return; }

    var actEl = target.closest('[data-action]');
    if (!actEl) return;
    var action = actEl.getAttribute('data-action');
    var qid = actEl.getAttribute('data-qid');

    if (action === 'ask-mode') { askKind = actEl.getAttribute('data-kind') === 'drawing' ? 'drawing' : 'text'; showChatError(''); renderAskMode(); return; }
    if (action === 'vote') { handleVote(qid, actEl.getAttribute('data-type')); return; }
    if (action === 'share') { handleShare(qid); return; }
    if (action === 'report') { openReport(actEl.getAttribute('data-target') || 'reply', qid); return; }
    if (action === 'close-report') { closeReport(); return; }
    if (action === 'report-reason') { selectReportReason(actEl.getAttribute('data-reason')); return; }
    if (action === 'open-invite') { openInviteModal(); return; }
    if (action === 'close-invite') { closeInviteModal(); return; }
    if (action === 'copy-invite') { handleCopyInvite(); return; }
    if (action === 'close-auth') { closeAuthModal(); return; }
    if (action === 'auth-tab') { authMode = actEl.getAttribute('data-mode') || 'login'; renderAuthModal(); return; }
    if (action === 'auth-submit') { handleAuthSubmit(); return; }
    if (action === 'auth-google') { handleGoogleSignIn(); return; }
    if (action === 'auth-logout') { handleAuthLogout(); return; }
    if (action === 'copy-user-code') { handleCopyUserCode(); return; }
    if (action === 'claim') { handleClaim(qid); return; }
    if (action === 'skip') { handleSkip(qid); return; }
    if (action === 'send-reply') { handleSendReply(qid); return; }
    if (action === 'send-drawing-reply') { handleSendDrawingReply(qid); return; }
    if (action === 'cancel-waiting') { handleCancelWaiting(qid); return; }
    if (action === 'timelapse') { openTimelapse(qid); return; }
    if (action === 'close-timelapse') { closeTimelapse(); return; }
    if (action === 'timelapse-replay') { playTimelapse(); return; }
    if (action === 'draw-color') {
      var edC = getDrawingEditor(qid);
      edC.eraser = false;
      edC.color = actEl.getAttribute('data-color') || Logic.DRAWING_COLORS[0];
      updateDrawingToolUI(qid);
      return;
    }
    if (action === 'draw-eraser') { var edE = getDrawingEditor(qid); edE.eraser = true; updateDrawingToolUI(qid); return; }
    if (action === 'draw-size') { var edS = getDrawingEditor(qid); edS.size = Number(actEl.getAttribute('data-size')) || 6; updateDrawingToolUI(qid); return; }
    if (action === 'draw-undo') {
      var edU = getDrawingEditor(qid); edU.strokes.pop();
      var cvU = document.querySelector('#drawingCanvas'); if (cvU) paintCanvasNow(cvU, edU.strokes);
      updateDrawingToolUI(qid); return;
    }
    if (action === 'draw-clear') {
      var edX = getDrawingEditor(qid); edX.strokes = [];
      var cvX = document.querySelector('#drawingCanvas'); if (cvX) paintCanvasNow(cvX, edX.strokes);
      updateDrawingToolUI(qid); return;
    }
    if (action === 'ai-chip') {
      var ta = $('#replyInput');
      if (ta) {
        drafts[qid] = insertAtCursor(ta, actEl.getAttribute('data-phrase') || '');
        var c = $('#replyCount');
        if (c) c.textContent = ta.value.length + '/500';
        var errEl = $('#replyError');
        if (errEl) errEl.textContent = '';
      }
      return;
    }
    if (action === 'edit-alias') { aliasEditing = true; aliasError = ''; renderAnswer(); var ai = $('#aliasInput'); if (ai) { ai.focus(); ai.select(); } return; }
    if (action === 'cancel-alias') { aliasEditing = false; aliasError = ''; renderAnswer(); return; }
    if (action === 'save-alias') { handleSaveAlias(); return; }
    if (action === 'close-admin') { closeAdminModal(); return; }
    if (action === 'admin-reload') { if (adminUnlocked) loadAdminData(); else loadAdminGate(); return; }
    if (action === 'admin-pass-setup') { handleAdminPassSetup(); return; }
    if (action === 'admin-pass-verify') { handleAdminPassVerify(); return; }
    if (action === 'admin-lock') { adminUnlocked = false; adminPassError = ''; adminNoticeDraft = null; adminMaintDraft = null; renderAdmin(); return; }
    if (action === 'admin-tab') { adminTab = actEl.getAttribute('data-tab') || 'reports'; adminError = ''; renderAdmin(); return; }
    if (action === 'admin-refresh') { loadAdminData(); return; }
    if (action === 'admin-delete-question') { handleAdminDeleteQuestion(actEl.getAttribute('data-qid'), actEl.getAttribute('data-from') || 'panel'); return; }
    if (action === 'admin-resolve-report') { handleAdminResolveReport(actEl.getAttribute('data-rid')); return; }
    if (action === 'admin-save-notice') { handleAdminSaveNotice(); return; }
    if (action === 'admin-save-maintenance') { handleAdminSaveMaintenance(); return; }
    if (action === 'admin-grant') { handleAdminGrant(actEl.getAttribute('data-uid'), Number(actEl.getAttribute('data-amount') || 0)); return; }
    if (action === 'go-chat' || action === 'go-answer') { switchView(action === 'go-chat' ? 'chat' : 'answer'); return; }
  }

  function onInput(ev) {
    var t = ev.target;
    if (!(t instanceof Element)) return;
    if (t.id === 'questionInput') {
      updateQuestionCount();
      if ($('#questionError').textContent) showChatError('');
      return;
    }
    if (t.id === 'replyInput') {
      var qid = t.getAttribute('data-qid');
      drafts[qid] = t.value;
      var c = $('#replyCount');
      if (c) {
        c.textContent = t.value.length + '/500';
        c.classList.toggle('is-near', t.value.length > 470);
      }
      var errEl = $('#replyError');
      if (errEl && errEl.textContent) errEl.textContent = '';
      return;
    }
    if (t.id === 'aliasInput') {
      if (aliasError) { aliasError = ''; var ae = $('#aliasError'); if (ae) ae.textContent = ''; }
      return;
    }
    if (t.id === 'drawingCaption') {
      var dqid = t.getAttribute('data-qid');
      var ded = getDrawingEditor(dqid);
      ded.caption = t.value;
      var dc = $('#drawingCount');
      if (dc) dc.textContent = Logic.charLength(t.value) + '/' + Logic.LIMITS.DRAWING_MAX_CAPTION;
      var de = $('#drawingError'); if (de && de.textContent) de.textContent = '';
      return;
    }
    if (t.id === 'adminNoticeInput') {
      var st = Logic.normalizeSiteStatus(state.status);
      if (!adminNoticeDraft) adminNoticeDraft = { text: st.notice, enabled: st.noticeEnabled };
      adminNoticeDraft.text = t.value;
      var nc = $('#adminNoticeCount');
      if (nc) nc.textContent = Logic.charLength(t.value) + '/' + Logic.SITE_NOTICE_MAX;
      return;
    }
    if (t.id === 'adminMaintInput') {
      var st2 = Logic.normalizeSiteStatus(state.status);
      if (!adminMaintDraft) adminMaintDraft = { maintenance: st2.maintenance, message: st2.maintenanceMessage };
      adminMaintDraft.message = t.value;
      var mc = $('#adminMaintCount');
      if (mc) mc.textContent = Logic.charLength(t.value) + '/' + Logic.SITE_MAINTENANCE_MAX;
      return;
    }
  }

  function onChange(ev) {
    var t = ev.target;
    if (!(t instanceof Element)) return;
    if (t.id === 'adminNoticeEnabled') {
      var st = Logic.normalizeSiteStatus(state.status);
      if (!adminNoticeDraft) adminNoticeDraft = { text: st.notice, enabled: st.noticeEnabled };
      adminNoticeDraft.enabled = !!t.checked;
      renderAdmin();
      return;
    }
    if (t.id === 'adminMaintEnabled') {
      var st2 = Logic.normalizeSiteStatus(state.status);
      if (!adminMaintDraft) adminMaintDraft = { maintenance: st2.maintenance, message: st2.maintenanceMessage };
      adminMaintDraft.maintenance = !!t.checked;
      renderAdmin();
      return;
    }
  }

  function onKeydown(ev) {
    if (ev.key === 'Escape') {
      if (!$('#timelapseModal').hidden) closeTimelapse();
      if (!$('#reportModal').hidden) closeReport();
      if (!$('#inviteModal').hidden) closeInviteModal();
      if (!$('#authModal').hidden) closeAuthModal();
      if (!$('#adminModal').hidden) closeAdminModal();
      return;
    }
    if (ev.key === 'Enter') {
      var tEl = ev.target;
      if (tEl instanceof Element && tEl.tagName === 'INPUT' && tEl.closest('#authBody')) {
        ev.preventDefault();
        handleAuthSubmit();
        return;
      }
      if (tEl instanceof Element && tEl.id === 'adminPassInput') { ev.preventDefault(); handleAdminPassVerify(); return; }
      if (tEl instanceof Element && (tEl.id === 'adminPassNew' || tEl.id === 'adminPassConfirm')) { ev.preventDefault(); handleAdminPassSetup(); return; }
    }
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      var t = ev.target;
      if (t instanceof Element && t.id === 'replyInput') {
        ev.preventDefault();
        handleSendReply(t.getAttribute('data-qid'));
      }
    }
  }

  function bindEvents() {
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onChange);
    document.addEventListener('keydown', onKeydown);

    var form = $('#questionForm');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var input = $('#questionInput');
        submitQuestion(input ? input.value : '');
      });
    }
    var reportSubmitBtn = $('#reportSubmit');
    if (reportSubmitBtn) reportSubmitBtn.addEventListener('click', function (ev) { ev.preventDefault(); submitReport(); });
  }

  // ──────────────────────────────────────────────── 정적 UI 구성
  function buildStaticUI() {
    var chips = $('#promptChips');
    if (chips) {
      chips.textContent = '';
      Logic.PROMPT_CHIPS.forEach(function (text) {
        chips.appendChild(el('button', { class: 'prompt-chip', type: 'button', 'data-prompt': text }, text));
      });
    }
    applyTheme(currentTheme());
    renderAskMode();
  }

  // ──────────────────────────────────────────────── 상태 수신
  function markInitialRendered() {
    state.questions.forEach(function (q) {
      if (q.status === 'answered' && q.reply) renderedReplies.add(replyKey(q));
    });
  }

  function onState(next) {
    if (!next) return;
    var prevTickets = lastTickets;
    state = next;
    syncAdminBonus();
    if (next.mode === 'firebase' && next.error) {
      // 실시간 연결이 도중에 끊긴 경우 — 토스트로 알리되 화면은 유지
      if (!onState._warnedAt || Date.now() - onState._warnedAt > 15000) {
        onState._warnedAt = Date.now();
        showToast(next.error.message || '실시간 연결이 불안정해요.');
      }
    }
    if (store && store.mode === 'demo') processPendingDemoReferrals();
    if (prevTickets != null && Logic.normalizeTickets(next.tickets) !== prevTickets) bumpTicketBadge();
    lastTickets = Logic.normalizeTickets(next.tickets);
    renderAll();
    updateAuthButton();
    var inv = $('#inviteModal');
    if (inv && !inv.hidden) refreshInviteModal();
    var sig = next.user ? (next.user.uid + '|' + (next.user.alias || '')) : 'anon';
    if (sig !== lastAuthSig) {
      lastAuthSig = sig;
      var am = $('#authModal');
      if (am && !am.hidden) renderAuthModal();
    } else {
      var pt = $('#authProfileTickets');
      if (pt) pt.textContent = Logic.normalizeTickets(next.tickets) + '장 🎟️';
    }
    // 관리자 패널이 열려 있으면 최신 상태 반영 (관리자 패널 안에서 입력 중일 때는 건드리지 않는다)
    var adm = $('#adminModal');
    if (adm && !adm.hidden && adminUnlocked && Logic.isAdminUser(state.user)) {
      var ae = document.activeElement;
      var typing = ae && ae.closest && ae.closest('#adminModal') && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
      if (!typing) renderAdmin();
    }
  }

  // ──────────────────────────────────────────────── 주기 작업(대기 시간 · 쿨다운 · 생각 중 문구)
  var statusIdx = 0;
  var lastStatusRotate = 0;
  var lastReferralTick = 0;
  function tick() {
    var now = Date.now();
    if (now - lastReferralTick > 1200) {
      lastReferralTick = now;
      if (store && store.mode === 'demo') processPendingDemoReferrals();
      else if (store && store.mode === 'firebase') pollFirebaseReferrals(false);
    }
    $all('[data-wait-created]').forEach(function (node) {
      var created = Number(node.getAttribute('data-wait-created'));
      node.textContent = '⏳ ' + Logic.formatWait(created, now);
    });
    updateCooldownUI();

    // ⏱️ 60초 답변 타이머 UI 갱신
    $all('[data-claim-timer]').forEach(function (node) {
      var claim = { at: Number(node.getAttribute('data-claim-at')) || 0 };
      var secs = Logic.claimSecondsLeft(claim, now);
      var level = Logic.claimTimerLevel(claim, now);
      var numEl = node.querySelector('.claim-timer-num');
      if (numEl) numEl.textContent = String(secs);
      node.classList.toggle('is-warn', level === 'warn');
      node.classList.toggle('is-danger', level === 'danger');
      node.classList.toggle('is-expired', level === 'expired');
      node.setAttribute('data-level', level);
      var fill = node.querySelector('.claim-timer-fill');
      if (fill) fill.style.width = Math.max(0, Math.min(100, Math.round(Logic.claimRemainingMs(claim, now) / Logic.LIMITS.CLAIM_TTL_MS * 100))) + '%';
    });

    // ⏳ 3분 이상 대기한 내 질문에만 '질문 취소 & 질문권 환불' 버튼 표시
    $all('[data-refund-qid]').forEach(function (btn) {
      var rq = findQuestion(btn.getAttribute('data-refund-qid'));
      var show = Logic.isRefundableWaiting(rq, now);
      if (btn.hidden === show) btn.hidden = !show;
    });

    // ⏱️ 60초 경과한 점유(claim) 처리 — 내 점유이면 자동 반납 + 안내 토스트
    var expiredMine = state.questions.filter(function (q) {
      return q.status === 'waiting' && q.claim && q.claim.by === myId() && !Logic.isClaimActive(q.claim, now);
    });
    var expiredAny = state.questions.some(function (q) {
      return q.status === 'waiting' && q.claim && !Logic.isClaimActive(q.claim, now);
    });
    if (expiredMine.length) {
      expiredMine.forEach(function (q) {
        var key = q.id + ':' + (q.claim ? q.claim.at : 0);
        if (expiredClaimKeys[key]) return;
        expiredClaimKeys[key] = true;
        delete drafts[q.id];
        delete drawingEditors[q.id];
        if (drawingDrag && drawingDrag.qid === q.id) drawingDrag = null;
        Promise.resolve(store.releaseClaim(q.id)).then(function () {
          showToast('60초가 지나 질문이 대기실로 돌아갔어요!');
          if (currentView === 'answer') renderAnswer();
        });
      });
      if (currentView === 'answer') renderAnswer();
    } else if (expiredAny && currentView === 'answer') {
      renderAnswer();
    }

    // 생각 중 문구 로테이션
    if (now - lastStatusRotate > 2400) {
      lastStatusRotate = now;
      var nodes = $all('[data-thinking] .thinking-status');
      if (nodes.length) {
        statusIdx = (statusIdx + 1) % Logic.THINKING_STATUSES.length;
        nodes.forEach(function (n) { n.textContent = Logic.THINKING_STATUSES[statusIdx]; });
      }
    }
  }

  // ──────────────────────────────────────────────── 서비스워커
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (!/^https?:$/.test(location.protocol)) return;
    // 로컬 테스트(localhost/127.0.0.1)나 배포(https) 모두 등록 가능
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* 오프라인 캐시는 선택 기능 */ });
    });
  }

  // ──────────────────────────────────────────────── 실시간 연결 실패 안내 (규칙 미게시 등)
  function classifyFirebaseError(err) {
    var code = err && err.code;
    if (code === 'permission-denied' || (typeof code === 'string' && code.indexOf('permission') !== -1)) {
      return {
        kind: 'permission',
        toast: '체험 모드로 시작했어요 (Firestore 규칙 게시 전)',
        notice: '🔒 Firestore 보안 규칙이 아직 게시되지 않아 지금은 체험 모드(로컬)로 동작해요. Firebase Console → Firestore → 규칙 탭에 firestore.rules 내용을 붙여넣고 게시한 뒤 [다시 연결]을 누르면 실시간 · LIVE 모드로 전환됩니다.'
      };
    }
    if (code === 'sdk_load_failed' || code === 'timeout') {
      return {
        kind: 'connection',
        toast: '실시간 연결에 실패해 체험 모드로 전환했어요',
        notice: '📡 실시간 서버에 연결하지 못해 지금은 체험 모드(로컬)로 동작해요. 네트워크를 확인한 뒤 [다시 연결]을 눌러 주세요.'
      };
    }
    return {
      kind: 'connection',
      toast: '실시간 연결에 실패해 체험 모드로 전환했어요',
      notice: '📡 실시간 서버 연결이 원활하지 않아 지금은 체험 모드(로컬)로 동작해요. 잠시 후 [다시 연결]을 눌러 주세요.'
    };
  }

  function showLiveNotice(text) {
    var box = $('#liveNotice');
    var txt = $('#liveNoticeText');
    if (!box || !txt) return;
    if (text) { txt.textContent = text; box.hidden = false; }
    else { box.hidden = true; txt.textContent = ''; }
  }

  // ──────────────────────────────────────────────── 부팅
  function boot() {
    buildStaticUI();
    bindEvents();
    // ?ref=초대자ID 를 먼저 읽고 주소창에서 정리(새로고침 중복 방지)
    pendingRef = Logic.parseRefFromSearch(location.search);
    if (pendingRef) cleanRefFromUrl();
    var cfg = window.HUMANAI_CONFIG || {};
    var fallbackReason = null;
    // 🎟️ 하루 2장 자동 충전(한국시간 0시 기준) — 앱을 열 때와 티켓을 확인할 때마다 적용
    var refillInfo = Shared.ensureDailyTickets(Date.now());

    var start = Promise.resolve();
    if (Logic.isFirebaseConfig(cfg.firebaseConfig) && window.HumanAICloud) {
      var timeoutPromise = new Promise(function (_, reject) {
        setTimeout(function () {
          var e = new Error('Firebase 연결 시간 초과');
          e.code = 'timeout';
          reject(e);
        }, 9000);
      });
      start = Promise.race([window.HumanAICloud.init(cfg), timeoutPromise]).then(function (st) {
        store = window.HumanAICloud;
        return st;
      }).catch(function (err) {
        // 규칙 미게시(permission-denied) · 네트워크 실패 등 → 체험 모드로 안전하게 폴백
        console.warn('[휴먼AI] 실시간 연결 실패 → 체험 모드로 전환:', err && (err.code || err.message));
        fallbackReason = classifyFirebaseError(err);
        return null;
      });
    }

    return start.then(function (st) {
      if (!store) {
        return window.HumanAIStore.init().then(function (demoState) {
          store = window.HumanAIStore;
          return demoState;
        });
      }
      return st;
    }).then(function (initialState) {
      clientId = store.getClientId();
      state = initialState || store.getState();
      if (state.user && state.user.alias) Shared.setAlias(state.user.alias);
      lastAuthSig = state.user ? (state.user.uid + '|' + (state.user.alias || '')) : 'anon';
      lastTickets = Logic.normalizeTickets(state.tickets);
      syncAdminBonus();
      markInitialRendered();
      updateAuthButton();

      // 헤더 모드 배지
      var badge = $('#modeBadge');
      if (badge) {
        if (store.mode === 'firebase') {
          badge.textContent = '실시간 · LIVE';
          badge.setAttribute('data-mode', 'firebase');
        } else {
          badge.textContent = '체험 모드 · 로컬';
          badge.setAttribute('data-mode', 'demo');
        }
      }

      store.subscribe(onState);
      renderAll();

      if (fallbackReason) {
        showLiveNotice(fallbackReason.notice);
        showToast(fallbackReason.toast);
      } else {
        showLiveNotice('');
        if (refillInfo && refillInfo.refilled) showToast('🎟️ 오늘의 질문권 2장이 자동 충전됐어요!');
      }

      // 🎁 친구 초대 유입 처리 + 초대 보상 확인
      handleIncomingReferral().then(function () {
        if (store.mode === 'firebase') pollFirebaseReferrals(true);
        else processPendingDemoReferrals();
      });

      setInterval(tick, 400);
      registerSW();
      window.__HUMANAI_READY__ = true;
    }).catch(function (err) {
      console.error('[휴먼AI] 부팅 오류', err);
      var t = $('#toast');
      if (t) { t.textContent = '앱을 시작하지 못했어요. 새로고침해 주세요.'; t.classList.add('show'); }
    });
  }

  // 테스트에서 내부 조회용(읽기 전용)
  window.__HUMANAI_DEBUG__ = {
    getState: function () { return state; },
    getStore: function () { return store; },
    getView: function () { return currentView; },
    getMyId: function () { return myId(); },
    isAdminUnlocked: function () { return adminUnlocked; },
    getAdminTab: function () { return adminTab; },
    getAskKind: function () { return askKind; },
    getCrisisCards: function () { return crisisCards; },
    getDrawingEditors: function () { return drawingEditors; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
