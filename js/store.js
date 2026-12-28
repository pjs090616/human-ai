/*
 * 휴먼AI — 체험 모드(데모) 저장소 + 공용 로컬 저장 도우미
 * localStorage 에 저장하고 BroadcastChannel 로 같은 브라우저의 다른 탭과 실시간 동기화한다.
 * 실시간 Firebase 모드(js/cloud.js)도 같은 Shared 도우미와 같은 메서드 계약을 사용한다.
 */
(function (root, factory) {
  var Logic = (root && root.HumanAILogic) || (typeof require !== 'undefined' ? require('./logic.js') : null);
  var api = factory(Logic);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) {
    root.HumanAIStore = api.DemoStore;
    root.HumanAIStore.Shared = api.Shared;
    root.HumanAIStore.DemoStore = api.DemoStore;
    root.HumanAIStore.LocalAuth = api.LocalAuth;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (Logic) {
  'use strict';

  var KEYS = {
    DEMO_STATE: 'humanai:demo:v1',
    CLIENT_ID: 'humanai:clientId',
    ALIAS: 'humanai:alias',
    MY_VOTES: 'humanai:myVotes',
    COOLDOWNS: 'humanai:cooldowns',
    TICKETS: 'humanai:tickets',
    LAST_REFILL: 'humanai:lastTicketRefillDate',
    REFERRAL_EVENTS: 'humanai:referrals',
    REDEEMED_REF: 'humanai:redeemedRef',
    REFERRAL_CLAIMS: 'humanai:referralClaims',
    INVITED_COUNT: 'humanai:invitedCount',
    AUTH_UID: 'humanai:authUid',
    LOCAL_ACCOUNTS: 'humanai:localAccounts',
    THEME: 'humanai:theme',
    SITE_STATUS: 'humanai:siteStatus',
    ADMIN_CONFIG: 'humanai:adminConfig',
    BONUS_APPLIED: 'humanai:bonusApplied',
    REFUNDED: 'humanai:refundedQuestions'
  };

  // 테스트(Node)에서도 동작하도록 저장소를 주입 가능하게 둔다.
  var memoryStore = {};
  var memoryStorage = {
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(memoryStore, k) ? memoryStore[k] : null; },
    setItem: function (k, v) { memoryStore[k] = String(v); },
    removeItem: function (k) { delete memoryStore[k]; }
  };

  function storage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch (e) { /* ignore */ }
    return memoryStorage;
  }

  var identityPersistent = false;
  function identityStore() {
    if (!identityPersistent) {
      try {
        if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
      } catch (e) { /* ignore */ }
    }
    return storage();
  }

  // 로그인한 계정(uid)이 있으면 티켓 · 일일충전 · 초대 보상 한도를 그 계정 전용 슬롯에 저장한다.
  var authUidMem = null;
  function scopedKey(base) {
    var uid = null;
    try { uid = Shared.getAuthUid(); } catch (e) { uid = authUidMem; }
    return uid ? base + ':' + uid : base;
  }

  function readJSON(key, fallback) {
    try {
      var raw = storage().getItem(key);
      if (raw == null) return fallback;
      var parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try { storage().setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  function newId(prefix) {
    var rand = Math.random().toString(36).slice(2, 8);
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + rand;
  }

  var Shared = {
    KEYS: KEYS,
    storage: storage,
    readJSON: readJSON,
    writeJSON: writeJSON,
    newId: newId,

    // 체험 모드에서는 탭별 익명 사용자(sessionStorage) — 같은 브라우저의 다른 탭 = 다른 사람처럼 친구 초대를 시험해 볼 수 있다.
    // 실시간(Firebase) 모드에서는 브라우저에 영구 저장(localStorage) — 내가 답한 질문·대시보드가 유지된다.
    setIdentityMode: function (persistent) { identityPersistent = !!persistent; },

    // 로그인 계정 uid (로그인하지 않으면 null) — 로그인 유지 옵션에 따라 session/local 저장
    setAuthUid: function (uid, keep) {
      authUidMem = uid ? String(uid) : null;
      try { storage().removeItem(KEYS.AUTH_UID); } catch (e) { /* ignore */ }
      try { if (typeof sessionStorage !== 'undefined' && sessionStorage) sessionStorage.removeItem(KEYS.AUTH_UID); } catch (e) { /* ignore */ }
      if (uid) {
        try {
          var target = (keep !== false) ? storage() : ((typeof sessionStorage !== 'undefined' && sessionStorage) ? sessionStorage : storage());
          target.setItem(KEYS.AUTH_UID, String(uid));
        } catch (e) { /* ignore */ }
      }
    },

    getAuthUid: function () {
      if (authUidMem) return authUidMem;
      var v = null;
      try { if (typeof sessionStorage !== 'undefined' && sessionStorage) v = sessionStorage.getItem(KEYS.AUTH_UID); } catch (e) { /* ignore */ }
      if (!v) { try { v = storage().getItem(KEYS.AUTH_UID); } catch (e) { /* ignore */ } }
      authUidMem = v || null;
      return authUidMem;
    },

    // 요청 · 답장 · 투표 · 초대에 쓰는 실제 사용자 ID: 로그인했으면 uid, 아니면 탭 익명 ID
    getEffectiveId: function () {
      return Shared.getAuthUid() || Shared.getClientId();
    },

    getClientId: function () {
      var store = identityStore();
      var id = null;
      try { id = store.getItem(KEYS.CLIENT_ID); } catch (e) { /* ignore */ }
      if (!id) {
        id = newId('human');
        try { store.setItem(KEYS.CLIENT_ID, id); } catch (e) { /* ignore */ }
      }
      return id;
    },

    getAlias: function () {
      var alias = null;
      try { alias = storage().getItem(KEYS.ALIAS); } catch (e) { /* ignore */ }
      if (!alias) {
        alias = Logic.generateAlias();
        try { storage().setItem(KEYS.ALIAS, alias); } catch (e) { /* ignore */ }
      }
      return alias;
    },

    setAlias: function (alias) {
      try { storage().setItem(KEYS.ALIAS, String(alias)); return true; } catch (e) { return false; }
    },

    getMyVotes: function () {
      var v = readJSON(KEYS.MY_VOTES, {});
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    },

    setMyVotes: function (votes) { writeJSON(KEYS.MY_VOTES, votes || {}); },

    getCooldowns: function () {
      var c = readJSON(KEYS.COOLDOWNS, {});
      return {
        lastQuestionAt: Number(c && c.lastQuestionAt) || 0,
        lastReplyAt: Number(c && c.lastReplyAt) || 0
      };
    },

    setCooldowns: function (c) {
      writeJSON(KEYS.COOLDOWNS, {
        lastQuestionAt: Number(c && c.lastQuestionAt) || 0,
        lastReplyAt: Number(c && c.lastReplyAt) || 0
      });
    },

    // 🎟️ 하루 2장 자동 충전 — 날짜(KST YYYY-MM-DD)가 바뀌었으면 2장 미만일 때만 2장으로 채운다.
    ensureDailyTickets: function (now) {
      var t = typeof now === 'number' ? now : Date.now();
      var today = Logic.kstDateString(t);
      var tk = scopedKey(KEYS.TICKETS), lk = scopedKey(KEYS.LAST_REFILL);
      var last = null, raw = null;
      try { last = storage().getItem(lk); } catch (e) { /* ignore */ }
      try { raw = storage().getItem(tk); } catch (e) { /* ignore */ }
      var cur = (raw == null || raw === '') ? Logic.LIMITS.INITIAL_TICKETS : Logic.normalizeTickets(Number(raw));
      if (!last) {
        try {
          storage().setItem(lk, today);
          storage().setItem(tk, String(cur));
        } catch (e) { /* ignore */ }
        return { tickets: cur, rolled: false, refilled: false, today: today };
      }
      var res = Logic.applyDailyRefill(cur, last, today);
      if (res.rolled) {
        try {
          storage().setItem(lk, res.lastTicketRefillDate);
          storage().setItem(tk, String(res.tickets));
        } catch (e) { /* ignore */ }
      }
      return { tickets: res.tickets, rolled: res.rolled, refilled: res.refilled, today: today };
    },

    getLastTicketRefillDate: function () {
      var v = null;
      try { v = storage().getItem(scopedKey(KEYS.LAST_REFILL)); } catch (e) { /* ignore */ }
      return v || '';
    },

    getTickets: function (now) {
      return Shared.ensureDailyTickets(now).tickets;
    },

    // ── 🎁 친구 초대(추천) 저장 도우미 ──
    getRedeemedRef: function () {
      try { return storage().getItem(KEYS.REDEEMED_REF) || ''; } catch (e) { return ''; }
    },
    setRedeemedRef: function (ref) {
      try { storage().setItem(KEYS.REDEEMED_REF, String(ref)); return true; } catch (e) { return false; }
    },
    getReferralEvents: function () {
      var a = readJSON(KEYS.REFERRAL_EVENTS, []);
      return Array.isArray(a) ? a : [];
    },
    setReferralEvents: function (arr) {
      writeJSON(KEYS.REFERRAL_EVENTS, Array.isArray(arr) ? arr : []);
    },
    addReferralEvent: function (ev) {
      var a = Shared.getReferralEvents();
      a.push(ev);
      Shared.setReferralEvents(a);
      return ev;
    },
    getReferralClaims: function (now) {
      var today = Logic.kstDateString(now);
      var c = readJSON(scopedKey(KEYS.REFERRAL_CLAIMS), null);
      if (!c || c.date !== today) return { date: today, count: 0 };
      return { date: today, count: Math.max(0, Math.floor(Number(c.count) || 0)) };
    },
    setReferralClaims: function (c) {
      writeJSON(scopedKey(KEYS.REFERRAL_CLAIMS), { date: c && c.date, count: Math.max(0, Math.floor(Number(c && c.count) || 0)) });
    },
    getInvitedCount: function () {
      var n = Number(readJSON(KEYS.INVITED_COUNT, 0));
      return isFinite(n) && n > 0 ? Math.floor(n) : 0;
    },
    setInvitedCount: function (n) {
      writeJSON(KEYS.INVITED_COUNT, Math.max(0, Math.floor(Number(n) || 0)));
    },

    setTickets: function (n) {
      var v = Logic.normalizeTickets(n);
      try { storage().setItem(scopedKey(KEYS.TICKETS), String(v)); } catch (e) { /* ignore */ }
      return v;
    },

    // ── ⏳ 질문 취소 & 질문권 환불 (질문 id 당 1회만 환불 — 중복 지급 방지) ──
    isRefunded: function (qid) {
      var map = readJSON(scopedKey(KEYS.REFUNDED), {});
      return !!(map && typeof map === 'object' && !Array.isArray(map) && map[String(qid || '')]);
    },
    /** 질문 id 에 대해 아직 환불하지 않았을 때만 질문권 +1 (최대 10장 상한) */
    refundOnce: function (qid) {
      var id = String(qid || '');
      var map = readJSON(scopedKey(KEYS.REFUNDED), {});
      if (!map || typeof map !== 'object' || Array.isArray(map)) map = {};
      var res = Logic.applyRefundOnce(Shared.getTickets(), map, id);
      if (!res.refunded) return { refunded: false, tickets: Logic.normalizeTickets(Shared.getTickets()), gained: 0, alreadyRefunded: res.alreadyRefunded };
      map[id] = Date.now();
      writeJSON(scopedKey(KEYS.REFUNDED), map);
      Shared.setTickets(res.tickets);
      return { refunded: true, tickets: res.tickets, gained: res.gained, alreadyRefunded: false };
    },

    // ── 🛡️ 관리자 · siteConfig (체험 모드 로컬 저장) ──
    getSiteStatusLocal: function () {
      return Logic.normalizeSiteStatus(readJSON(KEYS.SITE_STATUS, null));
    },
    setSiteStatusLocal: function (status) {
      writeJSON(KEYS.SITE_STATUS, Logic.normalizeSiteStatus(status));
    },
    getAdminConfigLocal: function () {
      return Logic.normalizeAdminConfig(readJSON(KEYS.ADMIN_CONFIG, null));
    },
    setAdminConfigLocal: function (cfg) {
      writeJSON(KEYS.ADMIN_CONFIG, {
        salt: String((cfg && cfg.salt) || ''),
        passHash: String((cfg && cfg.passHash) || ''),
        updatedAt: Number(cfg && cfg.updatedAt) || 0,
        updatedBy: String((cfg && cfg.updatedBy) || '')
      });
    },
    // 관리자 질문권 보너스 — 계정별로 마지막으로 반영한 nonce/누적량
    getBonusApplied: function (uid) {
      if (!uid) return null;
      var v = readJSON(KEYS.BONUS_APPLIED + ':' + uid, null);
      if (!v || typeof v !== 'object') return null;
      return { nonce: String(v.nonce || ''), amount: Math.max(0, Math.floor(Number(v.amount) || 0)) };
    },
    setBonusApplied: function (uid, applied) {
      if (!uid) return;
      writeJSON(KEYS.BONUS_APPLIED + ':' + uid, {
        nonce: String((applied && applied.nonce) || ''),
        amount: Math.max(0, Math.floor(Number(applied && applied.amount) || 0))
      });
    }
  };

  // ================================================================ 체험 모드 저장소
  var listeners = new Set();
  var channel = null;
  var currentState = null; // { questions, reports }
  var clientId = null;

  function loadState() {
    var s = readJSON(KEYS.DEMO_STATE, null);
    if (!s || !Array.isArray(s.questions)) return null;
    if (!Array.isArray(s.reports)) s.reports = [];
    return s;
  }

  function saveState() {
    writeJSON(KEYS.DEMO_STATE, currentState);
  }

  function notify() {
    var snapshot = DemoStore.getState();
    listeners.forEach(function (cb) {
      try { cb(snapshot); } catch (e) { /* ignore listener error */ }
    });
  }

  function reloadFromStorage() {
    var fresh = loadState();
    if (fresh) currentState = fresh;
    notify();
  }

  // 같은 변경이 BroadcastChannel + storage 이벤트로 두 번 도착하므로 한 번만 처리하도록 묶는다.
  // (불필요한 재렌더가 타자기 스트리밍을 중간에 덮어쓰는 것도 방지)
  var reloadTimer = null;
  function scheduleReload() {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(function () { reloadTimer = null; reloadFromStorage(); }, 35);
  }

  function broadcast() {
    if (channel) {
      try { channel.postMessage({ type: 'sync', at: Date.now() }); } catch (e) { /* ignore */ }
    }
  }

  function commit() {
    saveState();
    notify();
    broadcast();
  }

  var DemoStore = {
    mode: 'demo',
    startedAt: Date.now(),

    // 현재 유효 사용자 ID (로그인한 계정 uid가 있으면 uid, 아니면 탭 익명 ID)
    _me: function () { return Shared.getEffectiveId(); },

    init: function () {
      Shared.setIdentityMode(false);
      clientId = Shared.getClientId();
      currentState = loadState();
      if (!currentState) {
        currentState = { questions: Logic.buildSeedQuestions(Date.now()), reports: [] };
        saveState();
      }
      // 다른 탭과 실시간 동기화
      if (typeof BroadcastChannel !== 'undefined' && !channel) {
        try {
          channel = new BroadcastChannel('humanai-demo-sync');
          channel.onmessage = function () { scheduleReload(); };
        } catch (e) { channel = null; }
      }
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('storage', function (ev) {
          var k = ev && ev.key;
          if (!ev || !k || k === KEYS.DEMO_STATE || k === KEYS.REFERRAL_EVENTS || k === KEYS.SITE_STATUS || k === KEYS.ADMIN_CONFIG || k === KEYS.LOCAL_ACCOUNTS || k === KEYS.AUTH_UID || k.indexOf(KEYS.TICKETS) === 0 || k.indexOf(KEYS.LAST_REFILL) === 0 || k.indexOf(KEYS.REFERRAL_CLAIMS) === 0 || k.indexOf(KEYS.BONUS_APPLIED) === 0) scheduleReload();
        });
      }
      return Promise.resolve(DemoStore.getState());
    },

    subscribe: function (cb) {
      listeners.add(cb);
      return function () { listeners.delete(cb); };
    },

    getClientId: function () { return clientId || Shared.getClientId(); },

    getState: function () {
      var s = currentState || { questions: [], reports: [] };
      var me = Shared.getEffectiveId();
      var myReferrals = Shared.getReferralEvents().filter(function (e) { return e && e.inviterId === me; });
      var user = LocalAuth.currentUser();
      var acct = user ? LocalAuth._accounts()[user.uid] : null;
      return {
        mode: 'demo',
        questions: s.questions || [],
        reports: s.reports || [],
        myVotes: Shared.getMyVotes(),
        cooldowns: Shared.getCooldowns(),
        alias: Shared.getAlias(),
        tickets: Shared.getTickets(),
        referrals: myReferrals,
        invitedCount: myReferrals.length,
        redeemedRef: Shared.getRedeemedRef(),
        user: user,
        status: Shared.getSiteStatusLocal(),
        bonus: acct ? { bonusTickets: Math.max(0, Math.floor(Number(acct.bonusTickets) || 0)), bonusNonce: String(acct.bonusNonce || '') } : null
      };
    },

    // 다른 탭에 변경(친구 초대 기록 등)을 알린다 — BroadcastChannel 로 즉시 동기화
    announce: function () { broadcast(); },

    addQuestion: function (text, opts) {
      var now = Date.now();
      var kind = (opts && opts.kind === 'drawing') ? 'drawing' : 'text';
      var cooldowns = Shared.getCooldowns();
      var cd = Logic.checkCooldown(cooldowns.lastQuestionAt, now, Logic.LIMITS.QUESTION_COOLDOWN_MS);
      if (!cd.ok) return Promise.resolve({ ok: false, code: 'cooldown', remainingMs: cd.remainingMs, seconds: cd.seconds });

      var me = Shared.getEffectiveId();
      var waitingOthers = Logic.countWaitingOthers(currentState.questions, me);
      var tickets = Shared.getTickets();
      var decision = Logic.canAskQuestion(tickets, waitingOthers);
      if (!decision.ok) {
        return Promise.resolve({
          ok: false, code: 'no_ticket', waitingOthers: waitingOthers, tickets: tickets,
          message: Logic.ticketBlockedMessage(waitingOthers)
        });
      }

      var question = {
        id: Shared.newId('q'),
        text: text,
        kind: kind,
        createdAt: now,
        status: 'waiting',
        askedBy: me,
        claim: null,
        reply: null
      };
      currentState.questions.push(question);
      if (decision.cost > 0) Shared.setTickets(Logic.applyAskTickets(tickets, decision.cost));
      cooldowns.lastQuestionAt = now;
      Shared.setCooldowns(cooldowns);
      commit();
      return Promise.resolve({
        ok: true, question: question, cost: decision.cost, free: decision.free,
        waitingOthers: waitingOthers, tickets: Shared.getTickets()
      });
    },

    claimQuestion: function (id) {
      var me = Shared.getEffectiveId();
      var now = Date.now();
      var q = currentState.questions.find(function (x) { return x.id === id; });
      if (!q) return Promise.resolve({ ok: false, code: 'not_found' });
      if (q.status !== 'waiting') return Promise.resolve({ ok: false, code: 'not_waiting' });
      var cs = Logic.claimState(q, me, now);
      if (cs === 'other') return Promise.resolve({ ok: false, code: 'claimed' });
      q.claim = { by: me, alias: Shared.getAlias(), at: now };
      commit();
      return Promise.resolve({ ok: true, question: q });
    },

    releaseClaim: function (id) {
      var me = Shared.getEffectiveId();
      var q = currentState.questions.find(function (x) { return x.id === id; });
      if (!q) return Promise.resolve({ ok: false, code: 'not_found' });
      if (q.claim && q.claim.by === me) {
        q.claim = null;
        commit();
      }
      return Promise.resolve({ ok: true });
    },

    answerQuestion: function (id, text, opts) {
      var me = Shared.getEffectiveId();
      var now = Date.now();
      var cooldowns = Shared.getCooldowns();
      var cd = Logic.checkCooldown(cooldowns.lastReplyAt, now, Logic.LIMITS.REPLY_COOLDOWN_MS);
      if (!cd.ok) return Promise.resolve({ ok: false, code: 'cooldown', remainingMs: cd.remainingMs, seconds: cd.seconds });

      var q = currentState.questions.find(function (x) { return x.id === id; });
      if (!q) return Promise.resolve({ ok: false, code: 'not_found' });
      if (q.status !== 'waiting') return Promise.resolve({ ok: false, code: 'not_waiting' });
      var cs = Logic.claimState(q, me, now);
      if (cs === 'other') return Promise.resolve({ ok: false, code: 'claimed' });

      var alias = Shared.getAlias();
      var drawing = opts && opts.drawing;
      if (drawing) {
        var chk = Logic.validateDrawingReply({ imageData: drawing.data, strokes: drawing.strokes, caption: drawing.caption });
        if (!chk.ok) return Promise.resolve({ ok: false, code: chk.code, message: chk.error });
        text = chk.text;
      }
      q.status = 'answered';
      q.claim = null;
      var reply = {
        text: text,
        alias: alias,
        authorId: me,
        createdAt: now,
        votes: { fooled: 0, human: 0 }
      };
      if (drawing) {
        reply.drawingData = chk.imageData;
        reply.drawingCaption = chk.caption;
        reply.drawingStrokes = chk.strokesJson;
      }
      q.reply = reply;
      cooldowns.lastReplyAt = now;
      Shared.setCooldowns(cooldowns);
      var reward = Logic.applyAnswerReward(Shared.getTickets());
      Shared.setTickets(reward.tickets);
      commit();
      return Promise.resolve({ ok: true, question: q, ticketGained: reward.gained, tickets: reward.tickets });
    },

    // ⏳ 3분 이상 대기한 내 질문을 취소하고 질문권을 1장(질문 id당 1회만) 돌려받는다
    cancelQuestion: function (id) {
      var me = Shared.getEffectiveId();
      var now = Date.now();
      var q = currentState.questions.find(function (x) { return x.id === id; });
      if (!q) return Promise.resolve({ ok: false, code: 'not_found', message: '질문을 찾을 수 없어요.' });
      if (q.askedBy !== me) return Promise.resolve({ ok: false, code: 'not_owner', message: '내가 올린 질문만 취소할 수 있어요.' });
      if (q.status !== 'waiting') return Promise.resolve({ ok: false, code: 'not_waiting', message: '이미 답장이 달렸거나 취소된 질문이에요.' });
      if (!Logic.isRefundableWaiting(q, now)) {
        return Promise.resolve({ ok: false, code: 'not_elapsed', remainingMs: Logic.LIMITS.REFUND_WAIT_MS - Math.max(0, now - (Number(q.createdAt) || 0)) });
      }
      q.status = 'canceled';
      q.claim = null;
      q.canceledAt = now;
      var refund = Shared.refundOnce(id);
      commit();
      return Promise.resolve({ ok: true, question: q, refunded: refund.refunded, gained: refund.gained, tickets: Shared.getTickets() });
    },

    vote: function (id, type) {
      if (type !== 'fooled' && type !== 'human') return Promise.resolve({ ok: false, code: 'bad_type' });
      var q = currentState.questions.find(function (x) { return x.id === id; });
      if (!q || !q.reply) return Promise.resolve({ ok: false, code: 'not_answered' });
      var myVotes = Shared.getMyVotes();
      var prev = myVotes[id] || null;
      var votes = q.reply.votes || (q.reply.votes = { fooled: 0, human: 0 });
      if (prev === type) {
        votes[type] = Math.max(0, (Number(votes[type]) || 0) - 1);
        delete myVotes[id];
      } else {
        if (prev) votes[prev] = Math.max(0, (Number(votes[prev]) || 0) - 1);
        votes[type] = (Number(votes[type]) || 0) + 1;
        myVotes[id] = type;
      }
      Shared.setMyVotes(myVotes);
      commit();
      return Promise.resolve({ ok: true, stats: Logic.computeVoteStats(votes), myVote: myVotes[id] || null });
    },

    report: function (targetType, targetId, reason) {
      var reports = currentState.reports || (currentState.reports = []);
      reports.push({
        id: Shared.newId('r'),
        targetType: targetType,
        targetId: targetId,
        reason: reason,
        createdAt: Date.now()
      });
      commit();
      return Promise.resolve({ ok: true });
    },

    setAlias: function (name) {
      Shared.setAlias(name);
      notify();
      return Promise.resolve({ ok: true, alias: name });
    },

    // ── 🛡️ 관리자 기능 (체험 모드 · 로컬) — 실제 서비스에서는 Firestore 규칙 isAdmin() 이 서버에서 막는다 ──
    _isAdmin: function () { return Logic.isAdminUser(LocalAuth.currentUser()); },

    adminGetConfig: function () {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      return Promise.resolve({ ok: true, config: Shared.getAdminConfigLocal() });
    },

    adminSetConfig: function (doc) {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      var c = Logic.normalizeAdminConfig(doc);
      if (!c.configured) return Promise.resolve({ ok: false, code: 'invalid', message: '2차 비밀번호 설정 값이 올바르지 않아요.' });
      Shared.setAdminConfigLocal({
        salt: c.salt, passHash: c.passHash,
        updatedAt: Number(doc && doc.updatedAt) || Date.now(), updatedBy: String((doc && doc.updatedBy) || '')
      });
      return Promise.resolve({ ok: true, config: Shared.getAdminConfigLocal() });
    },

    adminFetchReports: function () {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      var reports = (currentState && currentState.reports) || [];
      return Promise.resolve({ ok: true, reports: Logic.sortReports(reports).map(function (r) { return Object.assign({}, r); }) });
    },

    adminDeleteReport: function (id) {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      currentState.reports = (currentState.reports || []).filter(function (r) { return r && r.id !== id; });
      commit();
      return Promise.resolve({ ok: true });
    },

    deleteQuestion: function (id) {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 삭제할 수 있어요.' });
      var before = currentState.questions.length;
      currentState.questions = currentState.questions.filter(function (q) { return q && q.id !== id; });
      if (currentState.questions.length === before) return Promise.resolve({ ok: false, code: 'not_found', message: '질문을 찾을 수 없어요.' });
      commit();
      return Promise.resolve({ ok: true });
    },

    adminSaveSiteStatus: function (status) {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      var built = Logic.buildSiteStatus(status, Date.now());
      if (!built.ok) return Promise.resolve({ ok: false, code: built.code, message: built.error });
      Shared.setSiteStatusLocal(built.status);
      notify();
      broadcast();
      return Promise.resolve({ ok: true, status: Shared.getSiteStatusLocal() });
    },

    adminFetchUsers: function () {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      var accts = LocalAuth._accounts();
      var list = Object.keys(accts).map(function (uid) {
        var a = accts[uid] || {};
        return {
          uid: uid,
          alias: String(a.alias || '알바'),
          username: String(a.username || ''),
          email: String(a.email || ''),
          provider: 'local',
          bonusTickets: Math.max(0, Math.floor(Number(a.bonusTickets) || 0)),
          bonusNonce: String(a.bonusNonce || '')
        };
      });
      list.sort(function (a, b) { return a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0; });
      return Promise.resolve({ ok: true, users: list });
    },

    // amount > 0 → bonusTickets 누적 지급 (+2 / +5) · amount <= 0 → 초기화 (bonusTickets 0 + 새 nonce)
    adminGrantBonus: function (uid, amount) {
      if (!DemoStore._isAdmin()) return Promise.resolve({ ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' });
      var accts = LocalAuth._accounts();
      var acct = accts[uid];
      if (!acct) return Promise.resolve({ ok: false, code: 'not_found', message: '사용자를 찾을 수 없어요.' });
      var add = Math.floor(Number(amount) || 0);
      var nonce = Shared.newId('bn');
      var now = Date.now();
      if (add > 0) {
        var grant = Logic.buildBonusGrant(acct.bonusTickets, add, nonce, now);
        acct.bonusTickets = grant.bonusTickets;
        acct.bonusNonce = grant.bonusNonce;
        acct.bonusUpdatedAt = grant.bonusUpdatedAt;
      } else {
        var reset = Logic.buildBonusReset(nonce, now);
        acct.bonusTickets = reset.bonusTickets;
        acct.bonusNonce = reset.bonusNonce;
        acct.bonusUpdatedAt = reset.bonusUpdatedAt;
      }
      LocalAuth._save(accts);
      notify();
      broadcast();
      return Promise.resolve({ ok: true, uid: uid, bonusTickets: acct.bonusTickets, bonusNonce: acct.bonusNonce });
    },

    // 디버그/테스트용: 체험 데이터 초기화
    resetDemo: function () {
      currentState = { questions: Logic.buildSeedQuestions(Date.now()), reports: [] };
      Shared.setTickets(Logic.LIMITS.INITIAL_TICKETS);
      commit();
      return Promise.resolve({ ok: true });
    }
  };


  // ================================================================ 체험 모드 간이 계정 (브라우저 로컬)
  // 실시간 Firebase Auth 를 쓸 수 없을 때(체험 모드 · 오프라인 폴백)에도 가입/로그인/비밀번호 찾기 UI 가 동작하도록
  // 이 브라우저(localStorage)에만 저장하는 간이 계정이다. 비밀번호는 솔트+해시로만 보관한다.
  var LocalAuth = {
    mode: 'local',
    _accounts: function () {
      var a = readJSON(KEYS.LOCAL_ACCOUNTS, {});
      return (a && typeof a === 'object' && !Array.isArray(a)) ? a : {};
    },
    _save: function (a) { writeJSON(KEYS.LOCAL_ACCOUNTS, a); },
    _hash: function (email, password) {
      return Logic.sha256Hex('human-ai-local-pw-v1:' + String(email || '').toLowerCase() + ':' + String(password || ''));
    },
    currentUser: function () {
      var uid = Shared.getAuthUid();
      if (!uid) return null;
      var accts = LocalAuth._accounts();
      var acct = accts[uid];
      if (!acct) return null;
      return {
        uid: uid, email: acct.email || '', username: acct.username || '',
        alias: acct.alias || '', userCode: Logic.userCodeFromUid(uid), provider: 'local'
      };
    },
    signUp: function (input) {
      var o = input || {};
      var v = Logic.validateSignup(o);
      if (!v.ok) return Promise.resolve({ ok: false, code: 'invalid-input', message: v.error, fieldErrors: v.errors });
      var accts = LocalAuth._accounts();
      var list = Object.keys(accts).map(function (k) { return accts[k]; });
      var email = v.values.email, username = v.values.username, alias = v.values.alias;
      if (list.some(function (a) { return String(a.email || '').toLowerCase() === email; })) {
        return Promise.resolve({ ok: false, code: 'auth/email-already-in-use', message: Logic.authErrorMessage('auth/email-already-in-use') });
      }
      if (username && list.some(function (a) { return String(a.username || '') === username; })) {
        return Promise.resolve({ ok: false, code: 'username-taken', message: Logic.authErrorMessage('username-taken') });
      }
      var uid = 'local-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
      accts[uid] = {
        uid: uid, alias: alias, username: username, email: email,
        pwHash: LocalAuth._hash(email, String(o.password || '')), createdAt: Date.now()
      };
      LocalAuth._save(accts);
      Shared.setAuthUid(uid, o.keepLoggedIn !== false);
      Shared.setAlias(alias);
      return Promise.resolve({ ok: true, user: LocalAuth.currentUser() });
    },
    signIn: function (identifier, password, keepLoggedIn) {
      var p = Logic.parseLoginIdentifier(identifier);
      if (!p.value) return Promise.resolve({ ok: false, code: 'invalid-input', message: '아이디 또는 이메일을 입력해 주세요.' });
      if (p.kind === 'email' && !Logic.isValidEmail(p.value)) return Promise.resolve({ ok: false, code: 'auth/invalid-email', message: Logic.authErrorMessage('auth/invalid-email') });
      if (!Logic.isValidPassword(password)) return Promise.resolve({ ok: false, code: 'auth/weak-password', message: '비밀번호는 6자 이상으로 입력해 주세요.' });
      var accts = LocalAuth._accounts();
      var list = Object.keys(accts).map(function (k) { return accts[k]; });
      var found = list.filter(function (a) {
        return p.kind === 'email' ? String(a.email || '').toLowerCase() === p.value : String(a.username || '') === p.value;
      })[0];
      if (!found) return Promise.resolve({ ok: false, code: 'auth/invalid-credential', message: Logic.authErrorMessage('auth/invalid-credential') });
      if (LocalAuth._hash(found.email, String(password || '')) !== found.pwHash) {
        return Promise.resolve({ ok: false, code: 'auth/invalid-credential', message: Logic.authErrorMessage('auth/invalid-credential') });
      }
      Shared.setAuthUid(found.uid, keepLoggedIn !== false);
      Shared.setAlias(found.alias);
      return Promise.resolve({ ok: true, user: LocalAuth.currentUser() });
    },
    signOut: function () {
      Shared.setAuthUid(null);
      return Promise.resolve({ ok: true });
    },
    resetPassword: function (identifier) {
      var raw = String(identifier == null ? '' : identifier).trim();
      var p = Logic.parseResetIdentifier(raw);
      if (p.kind === 'empty') return Promise.resolve({ ok: false, code: 'empty-reset', message: '이메일 또는 식별코드를 입력해 주세요.' });
      var accts = LocalAuth._accounts();
      var list = Object.keys(accts).map(function (k) { return accts[k]; });
      if (p.kind === 'email') {
        if (!Logic.isValidEmail(p.value)) return Promise.resolve({ ok: false, code: 'invalid-email', message: Logic.authErrorMessage('auth/invalid-email') });
        var exists = list.some(function (a) { return String(a.email || '').toLowerCase() === p.value; });
        return Promise.resolve({
          ok: true, sent: exists, via: 'email',
          message: exists ? '체험 모드: 실제 재설정 메일은 실시간(Firebase) 모드에서 발송돼요.' : '해당 이메일로 가입된 체험 모드 계정이 없어요.'
        });
      }
      if (p.kind === 'code') {
        var hash = Logic.userCodeResetHash(p.value);
        var found = list.some(function (a) { return Logic.userCodeResetHash(Logic.userCodeFromUid(a.uid)) === hash; });
        return Promise.resolve({
          ok: true, sent: found, via: 'code',
          message: found ? '식별코드로 계정을 찾았어요. (체험 모드: 실제 재설정 메일은 실시간 모드에서 발송돼요.)' : '해당 식별코드로 가입된 계정을 찾지 못했어요.'
        });
      }
      return Promise.resolve({ ok: false, code: 'invalid-identifier', message: '이메일 또는 식별코드(HA-XXXX-XXXX)를 입력해 주세요.' });
    }
  };

  return { DemoStore: DemoStore, Shared: Shared, LocalAuth: LocalAuth };
});
