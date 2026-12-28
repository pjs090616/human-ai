#!/usr/bin/env node
/*
 * 휴먼AI — 실시간 Firebase(Firestore) 저장소 로직 테스트
 * 실제 Firebase 없이, Firestore compat SDK 와 같은 모양의 가짜 SDK를 주입해
 * js/cloud.js 의 onSnapshot 구독 · 트랜잭션 점유/답장 · increment 투표 · reports 생성을 검증한다.
 * 실행: node tests/cloud_test.js
 */
'use strict';

const path = require('path');
const Logic = require(path.join(__dirname, '..', 'js', 'logic.js'));
const StoreModule = require(path.join(__dirname, '..', 'js', 'store.js'));
const Shared = StoreModule.Shared;
const Cloud = require(path.join(__dirname, '..', 'js', 'cloud.js'));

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

// ─────────────────────────────── 가짜 Firestore SDK (compat 모양)
function createFakeFirebase() {
  const store = new Map(); // "collection/id" -> plain data
  const subs = [];
  const docSubs = []; // doc 단위 onSnapshot 구독 (siteConfig/status 등)
  let autoId = 0;
  let readCount = 0;
  const failCfg = {}; // collection -> { code }

  // ── 가짜 Firebase Auth (Email/Password · Google)
  const authUsers = new Map(); // email -> user
  const authUsersByUid = new Map();
  const authListeners = [];
  const sentResetEmails = [];
  let currentAuthUser = null;
  let authAutoUid = 0;
  let authOpMode = null; // 'operation-not-allowed' 등 강제 오류
  let googleMode = null; // 'popup-blocked' | 'operation-not-allowed' | 'unauthorized-domain'

  function mkUser(uid, email) {
    const u = {
      uid: uid, email: email, displayName: null, providerData: [{ providerId: 'password' }],
      updateProfile: function (p) { if (p && p.displayName != null) u.displayName = p.displayName; return Promise.resolve(); }
    };
    return u;
  }
  function fireAuthChange() { authListeners.slice().forEach(function (cb) { cb(currentAuthUser); }); }
  const auth = {
    currentUser: null,
    setPersistence: function () { return Promise.resolve(); },
    onAuthStateChanged: function (cb) {
      authListeners.push(cb);
      Promise.resolve().then(function () { cb(currentAuthUser); });
      return function () { const i = authListeners.indexOf(cb); if (i >= 0) authListeners.splice(i, 1); };
    },
    createUserWithEmailAndPassword: function (email, pw) {
      if (authOpMode) return Promise.reject(Object.assign(new Error(authOpMode), { code: 'auth/' + authOpMode }));
      if (authUsers.has(email)) return Promise.reject(Object.assign(new Error('email in use'), { code: 'auth/email-already-in-use' }));
      const uid = 'uid-' + (++authAutoUid);
      const u = mkUser(uid, email);
      u.__pw = pw;
      authUsers.set(email, u); authUsersByUid.set(uid, u);
      currentAuthUser = u; auth.currentUser = u; fireAuthChange();
      return Promise.resolve({ user: u });
    },
    signInWithEmailAndPassword: function (email, pw) {
      if (authOpMode) return Promise.reject(Object.assign(new Error(authOpMode), { code: 'auth/' + authOpMode }));
      const u = authUsers.get(email);
      if (!u || u.__pw !== pw) return Promise.reject(Object.assign(new Error('bad cred'), { code: 'auth/invalid-credential' }));
      currentAuthUser = u; auth.currentUser = u; fireAuthChange();
      return Promise.resolve({ user: u });
    },
    signInWithPopup: function (provider) {
      if (googleMode) return Promise.reject(Object.assign(new Error(googleMode), { code: 'auth/' + googleMode }));
      const uid = 'google-uid-1';
      let u = authUsersByUid.get(uid);
      if (!u) {
        u = mkUser(uid, 'google.user@example.com');
        u.displayName = '구글유저';
        u.providerData = [{ providerId: 'google.com' }];
        authUsersByUid.set(uid, u);
      }
      currentAuthUser = u; auth.currentUser = u; fireAuthChange();
      return Promise.resolve({ user: u });
    },
    signOut: function () {
      currentAuthUser = null; auth.currentUser = null; fireAuthChange();
      return Promise.resolve();
    },
    sendPasswordResetEmail: function (email) {
      if (!authUsers.has(email)) return Promise.reject(Object.assign(new Error('no user'), { code: 'auth/user-not-found' }));
      sentResetEmails.push(email);
      return Promise.resolve();
    }
  };
  fireAuthChange();

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  function applyUpdate(ref, upd) {
    const cur = store.get(ref.path);
    if (!cur) throw Object.assign(new Error('NOT_FOUND: ' + ref.path), { code: 'not-found' });
    Object.keys(upd).forEach(function (key) {
      const parts = key.split('.');
      let obj = cur;
      for (let i = 0; i < parts.length - 1; i++) {
        if (obj[parts[i]] == null || typeof obj[parts[i]] !== 'object') obj[parts[i]] = {};
        obj = obj[parts[i]];
      }
      const last = parts[parts.length - 1];
      let val = upd[key];
      if (val && typeof val === 'object' && Object.prototype.hasOwnProperty.call(val, '__increment')) {
        val = (Number(obj[last]) || 0) + val.__increment;
      } else {
        val = clone(val);
      }
      obj[last] = val;
    });
  }

  function snapDoc(ref) {
    const exists = store.has(ref.path);
    return { id: ref.id, exists: exists, data: function () { readCount++; return clone(store.get(ref.path) || {}); } };
  }

  function snapQuery(coll, limitN) {
    const docs = [];
    store.forEach(function (data, key) {
      const parts = key.split('/');
      if (parts[0] !== coll) return;
      docs.push({ id: parts[1], data: function () { readCount++; return clone(data); } });
    });
    docs.sort(function (a, b) { return (b.data().createdAt || 0) - (a.data().createdAt || 0); });
    const limited = docs.slice(0, limitN);
    return { docs: limited, forEach: function (fn) { limited.forEach(fn); } };
  }

  function notifyAll() {
    subs.slice().forEach(function (sub) {
      try { sub.cb(snapQuery(sub.coll, sub.limit)); } catch (e) { console.error('fake notify error', e); }
    });
  }

  function notifyColl(coll) {
    subs.filter(function (s) { return s.coll === coll; }).forEach(function (sub) {
      sub.cb(snapQuery(sub.coll, sub.limit));
    });
    docSubs.filter(function (s) { return s.coll === coll; }).forEach(function (s) {
      try { s.cb(snapDoc({ id: s.id, path: s.path })); } catch (e) { console.error('fake doc notify error', e); }
    });
  }

  function makeDocRef(coll, id) {
    const ref = {
      id: id,
      path: coll + '/' + id,
      get: function () {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        return Promise.resolve(snapDoc(ref));
      },
      set: function (data) {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        store.set(ref.path, clone(data));
        notifyColl(coll);
        return Promise.resolve();
      },
      update: function (upd) {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        applyUpdate(ref, upd);
        notifyColl(coll);
        return Promise.resolve();
      },
      delete: function () {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        store.delete(ref.path);
        notifyColl(coll);
        return Promise.resolve();
      },
      onSnapshot: function (cb, errCb) {
        const fail = failCfg[coll];
        if (fail) {
          Promise.resolve().then(function () { if (errCb) errCb(Object.assign(new Error(fail.code), { code: fail.code })); });
          return function () {};
        }
        const sub = { coll: coll, id: id, path: ref.path, cb: cb };
        docSubs.push(sub);
        cb(snapDoc({ id: id, path: ref.path }));
        return function () { const i = docSubs.indexOf(sub); if (i >= 0) docSubs.splice(i, 1); };
      }
    };
    return ref;
  }

  function snapQuery(coll, limitN, filters) {
    const docs = [];
    store.forEach(function (data, key) {
      const parts = key.split('/');
      if (parts[0] !== coll) return;
      if (filters && filters.length) {
        for (let i = 0; i < filters.length; i++) {
          const f = filters[i];
          if (f.op === '==' && data[f.field] !== f.val) return;
        }
      }
      docs.push({ id: parts[1], data: function () { readCount++; return clone(data); } });
    });
    docs.sort(function (a, b) { return (b.data().createdAt || 0) - (a.data().createdAt || 0); });
    const limited = docs.slice(0, limitN);
    return { docs: limited, forEach: function (fn) { limited.forEach(fn); }, size: limited.length };
  }

  function collection(coll) {
    let limitN = Infinity;
    const filters = [];
    const q = {
      orderBy: function () { return q; },
      limit: function (n) { limitN = n; return q; },
      where: function (field, op, val) { filters.push({ field: field, op: op, val: val }); return q; },
      get: function () {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        return Promise.resolve(snapQuery(coll, limitN, filters));
      },
      onSnapshot: function (cb) {
        const sub = { coll: coll, limit: limitN, cb: cb };
        subs.push(sub);
        cb(snapQuery(coll, limitN, filters));
        return function () {
          const i = subs.indexOf(sub);
          if (i >= 0) subs.splice(i, 1);
        };
      },
      doc: function (id) { return makeDocRef(coll, id); },
      add: function (data) {
        const fail = failCfg[coll];
        if (fail) return Promise.reject(Object.assign(new Error(fail.code), { code: fail.code }));
        const id = 'auto' + (++autoId);
        store.set(coll + '/' + id, clone(data));
        notifyColl(coll);
        return Promise.resolve(makeDocRef(coll, id));
      }
    };
    return q;
  }

  const db = {
    collection: function (coll) { return collection(coll); },
    runTransaction: function (fn) {
      const touched = new Set();
      const tx = {
        get: function (ref) { return Promise.resolve(snapDoc(ref)); },
        update: function (ref, upd) { applyUpdate(ref, upd); touched.add(ref.path.split('/')[0]); }
      };
      return Promise.resolve().then(function () { return fn(tx); }).then(function (res) {
        if (!touched.size) touched.add('questions');
        touched.forEach(function (coll) { notifyColl(coll); });
        return res;
      });
    }
  };

  const firestore = function () { return db; };
  firestore.FieldValue = { increment: function (n) { return { __increment: n }; } };

  auth.Auth = { Persistence: { LOCAL: 'local', SESSION: 'session', NONE: 'none' } };
  const firebaseNS = {
    apps: [],
    initializeApp: function (cfg) {
      const app = { options: cfg, firestore: function () { return db; }, auth: function () { return auth; } };
      firebaseNS.apps.push(app);
      return app;
    },
    firestore: firestore,
    auth: function () { return auth; }
  };
  firebaseNS.auth.Auth = auth.Auth;
  firebaseNS.auth.GoogleAuthProvider = function GoogleAuthProvider() { this.providerId = 'google.com'; };

  return {
    firebase: firebaseNS,
    seed: function (coll, id, data) { store.set(coll + '/' + id, clone(data)); },
    get: function (coll, id) { return clone(store.get(coll + '/' + id)); },
    all: function (coll) {
      const out = [];
      store.forEach(function (data, key) {
        if (key.split('/')[0] === coll) out.push({ id: key.split('/')[1], data: clone(data) });
      });
      return out;
    },
    setSubscribers: function () { return subs.length; },
    stats: function () { return { reads: readCount, subs: subs.length }; },
    setFail: function (coll, code) { if (code) failCfg[coll] = { code: code }; else delete failCfg[coll]; },
    authState: function () { return { current: currentAuthUser, sentResets: sentResetEmails.slice(), users: authUsersByUid.size }; },
    setAuthOpMode: function (m) { authOpMode = m || null; },
    setGoogleMode: function (m) { googleMode = m || null; }
  };
}

const CONFIG = {
  firebaseConfig: { apiKey: 'test-api-key', authDomain: 'human-ai-test.firebaseapp.com', projectId: 'human-ai-test', appId: '1:1:web:1' },
  sdkVersion: '10.12.2'
};

const now = Date.now();
const MIN = 60000;

const fake = createFakeFirebase();
fake.seed('questions', 'q-answered', {
  text: '시드 명답 질문', createdAt: now - 40 * MIN, status: 'answered', askedBy: 'seed',
  claim: null,
  reply: { text: '시드 명답 답장입니다.', alias: '알바 #101', authorId: 'seed-1', createdAt: now - 38 * MIN, votes: { fooled: 12, human: 3 } }
});
fake.seed('questions', 'q-waiting-other', {
  text: '다른 사람이 올린 대기 질문', createdAt: now - 2 * MIN, status: 'waiting', askedBy: 'other-asked', claim: null, reply: null
});

(async function run() {
  // 저장소 초기화
  const LS = Shared.storage();
  Object.values(Shared.KEYS).forEach(function (k) { try { LS.removeItem(k); } catch (e) {} });
  Shared.ensureDailyTickets(now); // 첫 방문 기준 날짜/2장 세팅
  Shared.setTickets(0);           // 대기 질문이 있는 상태에서 '무료 질문'을 먼저 검증하기 위해 0장으로

  section('1. init · onSnapshot 실시간 구독');
  let subscribed = 0;
  Cloud.subscribe(function () { subscribed++; });
  let st = await Cloud.init(CONFIG, fake.firebase);
  eq(Cloud.mode, 'firebase', '저장소 모드 firebase');
  eq(st.mode, 'firebase', '상태 mode=firebase');
  eq(st.ready, true, '첫 스냅샷 ready');
  eq(st.questions.length, 2, '문서 2개 수신');
  const answeredDoc = st.questions.find(function (q) { return q.id === 'q-answered'; });
  eq(answeredDoc.reply.votes.fooled, 12, '답장 votes.fooled 매핑');
  eq(answeredDoc.reply.votes.human, 3, '답장 votes.human 매핑');
  eq(fake.stats().subs, 1, 'questions 쿼리 구독 1개');
  eq(Cloud.init.length >= 1, true, 'init(config, firebaseNS) 시그니처');

  section('2. 질문 추가 · 티켓 무료/차단/소모');
  // 2-a. 티켓 0장 + 남의 대기 질문 0개 → 무료 질문
  fake.seed('questions', 'q-waiting-other2', { text: '임시', createdAt: now, status: 'waiting', askedBy: 'other', claim: null, reply: null });
  // 위 문서를 바로 answered 로 바꿔 대기 질문이 0개인 상황을 만든다
  fake.seed('questions', 'q-waiting-other2', {
    text: '이미 답변된 질문', createdAt: now - 1 * MIN, status: 'answered', askedBy: 'other', claim: null,
    reply: { text: '답장', alias: '알바 #2', authorId: 'x', createdAt: now - 1 * MIN, votes: { fooled: 0, human: 0 } }
  });
  // q-waiting-other 를 잠시 answered 로
  const savedWaiting = fake.get('questions', 'q-waiting-other');
  fake.seed('questions', 'q-waiting-other', Object.assign({}, savedWaiting, {
    status: 'answered', reply: { text: '임시 답장', alias: '알바 #3', authorId: 'x', createdAt: now - 60000, votes: { fooled: 1, human: 0 } }
  }));
  // 재구독 없이 상태를 맞추기 위해 Cloud 재init 대신: 새 질문 추가 시 questions 캐시가 오래됐으므로
  // fake 의 현재 구독 콜백을 다시 태우기 위해 새 문서를 하나 넣었다가 지워도 알림이 안 가므로,
  // Cloud 를 새로 만들지 않고도 상태를 갱신하도록 'report' 로 notify 를 유발한다.
  await Cloud.report('question', 'q-answered', '도배/광고'); // questions 컬렉션 notify 아님 → 상태 변화 없음
  // 티켓 0장 + 캐시에는 아직 waiting 1개가 남아 있음 → 차단이어야 정상
  let res = await Cloud.addQuestion('티켓 0장 차단 확인');
  eq(res.ok, false, '티켓 0 · 대기 질문 있음 → 차단'); eq(res.code, 'no_ticket', 'no_ticket 코드');

  // 대기 질문을 모두 answered 로 만들고 Cloud 를 새 구독으로 다시 초기화 (실제 앱 재접속과 같은 상황)
  Cloud._teardown();
  fake.seed('questions', 'q-waiting-other', Object.assign({}, savedWaiting, {
    status: 'answered', reply: { text: '이제 답장됨', alias: '알바 #3', authorId: 'x', createdAt: now - 60000, votes: { fooled: 1, human: 0 } }
  }));
  subscribed = 0;
  Cloud.subscribe(function () { subscribed++; });
  st = await Cloud.init(CONFIG, fake.firebase);
  eq(Logic.countWaitingOthers(st.questions, Cloud.getClientId()), 0, '남의 대기 질문 0개');
  Shared.setTickets(0);
  res = await Cloud.addQuestion('대기 질문이 없을 때 무료 질문이에요');
  eq(res.ok, true, '대기 질문 0 · 티켓 0 → 무료 질문 허용'); eq(res.free, true, 'free=true'); eq(res.cost, 0, 'cost=0'); eq(res.tickets, 0, '티켓 0 유지');
  check(!!fake.get('questions', res.question.id), '무료 질문이 Firestore에 저장됨');
  eq(fake.get('questions', res.question.id).status, 'waiting', '저장된 질문 상태 waiting');
  eq(fake.get('questions', res.question.id).reply, null, '새 질문 reply=null');
  eq(subscribed > 0, true, '스냅샷 알림으로 구독자 콜백 호출됨');

  // 2-b. 이제 남의 대기 질문이 1개(방금 내가 올린 질문은 제외해야 함) → 내 질문은 제외되므로 여전히 무료!
  res = await Cloud.addQuestion('내 질문만 대기 중이므로 또 무료');
  // (직전 질문 쿨다운 10초 때문에 차단될 수 있음 → 쿨다운 리셋 후 재시도)
  if (!res.ok && res.code === 'cooldown') {
    Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
    res = await Cloud.addQuestion('내 질문만 대기 중이므로 또 무료');
  }
  eq(res.ok, true, '내 질문만 있으면 무료 질문 가능'); eq(res.free, true, '내 질문은 대기 수에서 제외');
  const myFreeQ = res.question;

  // 2-c. 남의 대기 질문을 추가 → 이제 유료. 티켓 0장이면 차단
  fake.seed('questions', 'q-other-waiting', {
    text: '다른 알바가 답장할 질문', createdAt: Date.now() - 1000, status: 'waiting', askedBy: 'someone-else', claim: null, reply: null
  });
  // fake.seed 는 notify 를 부르지 않으므로 새 문서 set 으로 알림을 태운다
  await fake.firebase.initializeApp(CONFIG.firebaseConfig).firestore().collection('questions').doc('q-other-waiting-2').set({
    text: '다른 알바가 답장할 질문 2', createdAt: Date.now(), status: 'waiting', askedBy: 'someone-else', claim: null, reply: null
  });
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  res = await Cloud.addQuestion('티켓 0장으로 차단되어야 해요');
  eq(res.ok, false, '남의 대기 질문 등장 + 티켓 0 → 차단'); eq(res.code, 'no_ticket', '코드 no_ticket');
  check(res.message && res.message.indexOf('질문권이 다 떨어졌어요!') !== -1, '차단 메시지 반환');
  eq(res.waitingOthers, 2, '대기 중인 남의 질문 2개');

  // 2-d. 티켓 1장 충전 → 유료 질문 1장 소모
  Shared.setTickets(1);
  res = await Cloud.addQuestion('티켓 1장으로 유료 질문');
  eq(res.ok, true, '티켓 1장 질문 허용'); eq(res.cost, 1, 'cost=1'); eq(res.free, false, 'free=false'); eq(res.tickets, 0, '티켓 1 → 0');
  const paidQ = res.question;

  // 2-e. 쿨다운
  res = await Cloud.addQuestion('바로 연속 질문');
  eq(res.ok, false, '질문 10초 쿨다운'); eq(res.code, 'cooldown', '코드 cooldown');

  section('3. 점유(claim) 트랜잭션');
  const others = Cloud.getState().questions.filter(function (q) { return q.status === 'waiting' && q.askedBy !== Cloud.getClientId(); });
  check(others.length >= 1, '남의 대기 질문 존재');
  const target = others[0];
  res = await Cloud.claimQuestion(target.id);
  eq(res.ok, true, 'waiting 질문 점유 성공');
  eq(fake.get('questions', target.id).claim.by, Cloud.getClientId(), 'Firestore claim.by 기록');
  eq(fake.get('questions', target.id).claim.alias, Cloud.getState().alias, 'claim.alias 기록');

  // 다른 클라이언트가 유효하게 점유 중인 질문은 거부
  const target2 = others[1];
  const ref2 = fake.firebase.initializeApp(CONFIG.firebaseConfig).firestore().collection('questions').doc(target2.id);
  await ref2.update({ claim: { by: 'other-client', alias: '알바 #999', at: Date.now() } });
  res = await Cloud.claimQuestion(target2.id);
  eq(res.ok, false, '다른 알바가 점유 중인 질문은 거부'); eq(res.code, 'claimed', '코드 claimed');

  // 만료된 점유는 가져올 수 있음
  await ref2.update({ claim: { by: 'other-client', alias: '알바 #999', at: Date.now() - 130000 } });
  res = await Cloud.claimQuestion(target2.id);
  eq(res.ok, true, '만료된 점유는 가져오기 성공');

  // 이미 답변된 질문 점유 거부
  res = await Cloud.claimQuestion('q-answered');
  eq(res.ok, false, '답변된 질문 점유 거부'); eq(res.code, 'not_waiting', '코드 not_waiting');

  section('4. 답장(트랜잭션) · 티켓 +1 · 쿨다운');
  const beforeTickets = Shared.getTickets();
  res = await Cloud.answerQuestion(target.id, '결론부터 말씀드리면, 사람이 쓴 답장입니다.');
  eq(res.ok, true, '답장 전송 성공');
  eq(res.ticketGained, 1, '답장 보상 +1'); eq(res.tickets, beforeTickets + 1, '티켓 +1 반영');
  const savedAns = fake.get('questions', target.id);
  eq(savedAns.status, 'answered', 'Firestore status=answered');
  eq(savedAns.claim, null, '답장 후 claim 해제');
  eq(savedAns.reply.authorId, Cloud.getClientId(), 'reply.authorId = 내 클라이언트');
  eq(savedAns.reply.text, '결론부터 말씀드리면, 사람이 쓴 답장입니다.', 'reply.text 저장');
  eq(savedAns.reply.votes.fooled, 0, '새 답장 votes.fooled=0');
  eq(savedAns.reply.votes.human, 0, '새 답장 votes.human=0');
  eq(Cloud.getState().questions.find(function (q) { return q.id === target.id; }).status, 'answered', '스냅샷으로 상태 반영');

  // 3초 쿨다운
  res = await Cloud.answerQuestion(target2.id, '너무 빠른 두 번째 답장');
  eq(res.ok, false, '답장 3초 쿨다운'); eq(res.code, 'cooldown', '코드 cooldown');

  // 다른 알바가 쓰고 있는 질문에는 답장 불가
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await ref2.update({ status: 'waiting', reply: null, claim: { by: 'other-client', alias: '알바 #999', at: Date.now() } });
  res = await Cloud.answerQuestion(target2.id, '남의 질문에 끼어들기');
  eq(res.ok, false, '다른 알바 점유 중 질문 답장 거부'); eq(res.code, 'claimed', '코드 claimed');

  // 점유 없이도 답장 가능(만료/미점유)
  await ref2.update({ claim: null });
  res = await Cloud.answerQuestion(target2.id, '점유 없이 바로 답장');
  eq(res.ok, true, '점유 없이도 답장 허용');

  section('5. 투표 FieldValue.increment (추가 · 변경 · 취소)');
  let vr = await Cloud.vote(target.id, 'fooled');
  eq(vr.ok, true, 'vote(fooled) 성공');
  eq(fake.get('questions', target.id).reply.votes.fooled, 1, 'increment로 fooled 1');
  eq(fake.get('questions', target.id).reply.votes.human, 0, 'human 0 유지');
  eq(Shared.getMyVotes()[target.id], 'fooled', 'myVotes 저장 fooled');
  eq(Cloud.getState().questions.find(function (q) { return q.id === target.id; }).reply.votes.fooled, 1, '상태 즉시 반영');

  vr = await Cloud.vote(target.id, 'human');
  eq(vr.ok, true, 'vote(human)로 변경 성공');
  eq(fake.get('questions', target.id).reply.votes.fooled, 0, '변경 시 fooled 1→0');
  eq(fake.get('questions', target.id).reply.votes.human, 1, '변경 시 human 0→1');
  eq(Shared.getMyVotes()[target.id], 'human', 'myVotes human');

  vr = await Cloud.vote(target.id, 'human');
  eq(vr.ok, true, '같은 표 재클릭 성공');
  eq(fake.get('questions', target.id).reply.votes.human, 0, '취소 시 human 1→0');
  eq(Shared.getMyVotes()[target.id], undefined, 'myVotes 제거');

  vr = await Cloud.vote('q-answered', 'fooled');
  eq(vr.ok, true, '시드 명답에 투표 성공');
  eq(fake.get('questions', 'q-answered').reply.votes.fooled, 13, '시드 12 → 13');
  eq(fake.get('questions', 'q-answered').reply.votes.human, 3, '시드 human 그대로 3');

  vr = await Cloud.vote('q-answered', 'nope');
  eq(vr.ok, false, '잘못된 투표 타입 거부'); eq(vr.code, 'bad_type', '코드 bad_type');

  section('6. 신고(reports create-only) · 알바명');
  vr = await Cloud.report('reply', target.id, '욕설/비하');
  eq(vr.ok, true, '신고 생성 성공');
  const reports = fake.all('reports');
  eq(reports.length, 2, 'reports 2건 (앞서 1건 + 지금 1건)');
  const lastReport = reports[reports.length - 1].data;
  eq(lastReport.targetType, 'reply', 'report.targetType');
  eq(lastReport.targetId, target.id, 'report.targetId');
  eq(lastReport.reason, '욕설/비하', 'report.reason');
  check(typeof lastReport.createdAt === 'number', 'report.createdAt 숫자');

  vr = await Cloud.setAlias('알바 #777');
  eq(vr.ok, true, 'setAlias 반환 ok'); eq(Cloud.getState().alias, '알바 #777', '상태 알바명 변경');
  eq(Shared.getAlias(), '알바 #777', 'Shared 저장 알바명 변경');

  section('7. 대시보드 통계');
  const myStats = Logic.tallySync(Cloud.getState().questions, Cloud.getClientId());
  check(myStats.answeredCount >= 2, '내가 답한 질문 수 집계', myStats.answeredCount);

  // ════════════════════════════════════════════════════════════════════
  section('8. 🎁 친구 초대(referrals) — 제출 · 조회 · claimed 처리 · 하루 5명 · 최대 10장 · permission-denied 안전');
  Shared.setAuthUid(null);
  const me = Cloud.getClientId();
  const day = Logic.kstDateString(Date.now());

  let r = await Cloud.submitReferral('human-friend-0001');
  eq(r.ok, true, 'submitReferral 성공');
  const refDocs0 = fake.all('referrals');
  eq(refDocs0.length, 1, 'referrals 문서 1개 생성');
  eq(refDocs0[0].data.inviterId, 'human-friend-0001', 'referral.inviterId');
  eq(refDocs0[0].data.inviteeId, me, 'referral.inviteeId = 내 유효 ID');
  eq(refDocs0[0].data.claimed, false, 'referral.claimed = false');
  check(typeof refDocs0[0].data.createdAt === 'number', 'referral.createdAt 숫자');
  r = await Cloud.submitReferral(me);
  eq(r.ok, false, '자기 자신 초대 거부'); eq(r.code, 'self', 'self 코드');
  eq(fake.all('referrals').length, 1, '자기 초대 문서는 생성되지 않음');
  r = await Cloud.submitReferral('a');
  eq(r.ok, false, '형식 오류 초대 코드 거부');

  // 내가 초대받은(내가 초대한) 3건을 심는다
  const t0 = Date.now();
  fake.seed('referrals', 'ref-r1', { inviterId: me, inviteeId: 'friend-a', createdAt: t0, claimed: false });
  fake.seed('referrals', 'ref-r2', { inviterId: me, inviteeId: 'friend-b', createdAt: t0 + 1, claimed: false });
  fake.seed('referrals', 'ref-r3', { inviterId: me, inviteeId: 'friend-c', createdAt: t0 + 2, claimed: false });
  Shared.setTickets(2);
  Shared.setReferralClaims({ date: day, count: 0 });
  Shared.setInvitedCount(0);

  r = await Cloud.claimInviterReferrals();
  eq(r.ok, true, 'claimInviterReferrals 성공');
  eq(r.invitedCount, 3, '초대한 친구 수 3명'); eq(r.claimed, 3, '미처리 3건 처리'); eq(r.gained, 6, '3명 × +2 = +6장');
  eq(r.tickets, 8, '티켓 2 → 8'); eq(r.dailyUsed, 3, '오늘 3명 처리');
  eq(fake.get('referrals', 'ref-r1').claimed, true, 'r1 claimed=true');
  check(typeof fake.get('referrals', 'ref-r1').claimedAt === 'number', 'r1 claimedAt 기록');
  eq(fake.get('referrals', 'ref-r2').claimed, true, 'r2 claimed=true');
  eq(fake.get('referrals', 'ref-r3').claimed, true, 'r3 claimed=true');
  eq(Shared.getTickets(), 8, '로컬 티켓 슬롯 8장');
  eq(Shared.getReferralClaims(Date.now()).count, 3, '오늘 처리 수 3 저장');
  eq(Cloud.getState().invitedCount, 3, '상태 invitedCount 3');

  r = await Cloud.claimInviterReferrals();
  eq(r.ok, true, '재조회 성공'); eq(r.claimed, 0, '이미 처리된 건 다시 지급 안 함'); eq(r.gained, 0, '추가 지급 0'); eq(r.tickets, 8, '티켓 8 유지'); eq(r.invitedCount, 3, '친구 수 유지 3');

  // 하루 5명 상한: 오늘 이미 5명 처리한 상태로
  Shared.setReferralClaims({ date: day, count: 5 });
  fake.seed('referrals', 'ref-r4', { inviterId: me, inviteeId: 'friend-d', createdAt: t0 + 3, claimed: false });
  r = await Cloud.claimInviterReferrals();
  eq(r.claimed, 0, '하루 5명 상한 → 처리 0'); eq(r.gained, 0, '보상 0'); eq(r.invitedCount, 4, '친구 수는 4로 집계');
  eq(fake.get('referrals', 'ref-r4').claimed, false, '상한 초과분은 미처리로 남김');

  // 다음 날: 어제 5명 처리 기록 → r4 처리 (+2, 8 → 10 상한)
  const yesterday = Logic.kstDateString(Date.now() - 24 * 3600 * 1000);
  Shared.setReferralClaims({ date: yesterday, count: 5 });
  r = await Cloud.claimInviterReferrals();
  eq(r.claimed, 1, '다음 날 r4 처리 1'); eq(r.gained, 2, '8 → 10 (상한으로 +2)'); eq(r.tickets, 10, '티켓 10 상한');
  eq(fake.get('referrals', 'ref-r4').claimed, true, 'r4 claimed=true');

  // 최대 10장 상태에서 추가 초대: 처리(claimed)는 되지만 티켓은 유지
  Shared.setReferralClaims({ date: day, count: 0 });
  fake.seed('referrals', 'ref-r5', { inviterId: me, inviteeId: 'friend-e', createdAt: t0 + 4, claimed: false });
  r = await Cloud.claimInviterReferrals();
  eq(r.claimed, 1, '10장 상태에서도 초대 1건 처리'); eq(r.gained, 0, '티켓 상한으로 gained=0'); eq(r.tickets, 10, '티켓 10 유지');
  eq(fake.get('referrals', 'ref-r5').claimed, true, 'r5 claimed=true');

  // permission-denied (referrals 규칙 미게시) → 조용히 결과 객체로 반환 (throw 없음)
  fake.setFail('referrals', 'permission-denied');
  r = await Cloud.claimInviterReferrals();
  eq(r.ok, false, 'referrals 권한 오류 → ok:false'); eq(r.code, 'permission', '코드 permission');
  check(r.message.indexOf('referrals') !== -1, '권한 오류 안내 문구', r.message);
  r = await Cloud.submitReferral('human-friend-0002');
  eq(r.ok, false, '권한 오류 시 submitReferral 도 ok:false'); eq(r.code, 'permission', 'submit 코드 permission');
  fake.setFail('referrals', null);
  r = await Cloud.claimInviterReferrals();
  eq(r.ok, true, '권한 오류 해제 후 정상 복구');

  // ════════════════════════════════════════════════════════════════════
  section('9. 👤 Firebase Auth — 가입 · 로그인 · Google · 로그아웃 · 비밀번호 찾기(이메일/식별코드)');
  Shared.setAuthUid(null);
  const anonTicketsBefore = Shared.getTickets();
  eq(typeof Cloud.hasAuth === 'function' && Cloud.hasAuth(), true, 'Firebase Auth 사용 가능(hasAuth)');
  eq(Cloud.getState().user, null, '로그아웃 상태 user=null');

  r = await Cloud.signUp({ alias: '알바 #402', username: 'ab', email: 'fan@example.com', password: 'secret1' });
  eq(r.ok, false, '짧은 아이디 가입 거부'); eq(r.code, 'invalid-input', 'invalid-input');
  r = await Cloud.signUp({ alias: '알바 #402', username: 'ichika_fan', email: 'fan@example.com', password: '123' });
  eq(r.ok, false, '짧은 비밀번호 가입 거부'); eq(r.code, 'invalid-input', 'invalid-input');
  eq(fake.get('users', 'uid-1'), undefined, '검증 실패 시 계정 생성 안 함');

  r = await Cloud.signUp({ alias: '알바 #402', username: 'ichika_fan', email: 'Fan@Example.com', password: 'secret1', keepLoggedIn: true });
  eq(r.ok, true, 'Firebase 회원가입 성공');
  const uid1 = r.user.uid;
  eq(uid1, 'uid-1', '가입 uid');
  eq(r.user.email, 'fan@example.com', '이메일 정규화 저장');
  eq(r.user.username, 'ichika_fan', '아이디 저장');
  eq(r.user.alias, '알바 #402', '닉네임 저장');
  eq(r.user.userCode, Logic.userCodeFromUid('uid-1'), '식별코드 = uid 기반 HA-XXXX-XXXX');
  eq(Shared.getAuthUid(), 'uid-1', '로그인 후 Shared authUid 설정');
  eq(Cloud.getClientId(), 'uid-1', '로그인 후 유효 ID = uid');
  eq(fake.get('users', 'uid-1').alias, '알바 #402', 'users/{uid} 프로필 저장');
  eq(fake.get('users', 'uid-1').provider, 'password', 'users/{uid}.provider=password');
  eq(fake.get('accountIndex', 'ichika_fan').uid, 'uid-1', 'accountIndex/{username} 저장');
  eq(fake.get('accountIndex', 'ichika_fan').email, 'fan@example.com', 'accountIndex 이메일 저장');
  await new Promise(function (res2) { setTimeout(res2, 20); });
  const ucodeHash1 = Logic.userCodeResetHash(Logic.userCodeFromUid('uid-1'));
  check(!!fake.get('userCodeIndex', ucodeHash1), 'userCodeIndex/{codeHash} 저장됨');
  eq(fake.get('userCodeIndex', ucodeHash1).email, 'fan@example.com', 'userCodeIndex 이메일 저장');

  // 로그인 계정 티켓은 uid 전용 슬롯
  Shared.setTickets(4);
  eq(Shared.storage().getItem('humanai:tickets:uid-1'), '4', '로그인 계정 티켓 uid 슬롯 저장');
  eq(Shared.getTickets(), 4, '로그인 중 티켓 4장');

  // 중복 가입
  r = await Cloud.signUp({ alias: '다른알바', username: 'other_id', email: 'fan@example.com', password: 'secret1' });
  eq(r.ok, false, '같은 이메일 중복 가입 거부'); eq(r.code, 'auth/email-already-in-use', 'email-already-in-use 코드');
  r = await Cloud.signUp({ alias: '다른알바', username: 'ichika_fan', email: 'other@example.com', password: 'secret1' });
  eq(r.ok, false, '같은 아이디 중복 가입 거부'); eq(r.code, 'username-taken', 'username-taken 코드');

  // 이메일/비밀번호 로그인
  r = await Cloud.signOut();
  eq(r.ok, true, '로그아웃 성공'); eq(Shared.getAuthUid(), null, '로그아웃 후 authUid null'); eq(Cloud.getState().user, null, '로그아웃 후 user null');
  eq(Shared.getTickets(), anonTicketsBefore, '로그아웃 후 익명 슬롯 티켓으로 복귀(계정 슬롯과 분리)');
  r = await Cloud.signIn('fan@example.com', 'wrongpw', true);
  eq(r.ok, false, '틀린 비밀번호 거부'); eq(r.code, 'auth/invalid-credential', 'invalid-credential 코드');
  check(r.message.indexOf('비밀번호가 맞지 않아요') !== -1, '로그인 실패 한국어 안내');
  r = await Cloud.signIn('fan@example.com', 'secret1', true);
  eq(r.ok, true, '이메일로 로그인 성공'); eq(r.user.uid, 'uid-1', '같은 uid'); eq(Shared.getTickets(), 4, '로그인 후 계정 티켓 4장 복귀');
  await Cloud.signOut();
  r = await Cloud.signIn('ichika_fan', 'secret1', true);
  eq(r.ok, true, '아이디로 로그인 성공 (accountIndex 조회)'); eq(r.user.uid, 'uid-1', '아이디 로그인 uid 일치');
  eq(r.user.username, 'ichika_fan', '로그인 후 username 복원');

  // 비밀번호 찾기 — 이메일
  r = await Cloud.resetPassword('fan@example.com');
  eq(r.ok, true, '이메일 재설정 메일 요청 성공'); eq(r.via, 'email', 'via=email');
  check(fake.authState().sentResets.indexOf('fan@example.com') !== -1, 'sendPasswordResetEmail 호출됨(이메일)');
  r = await Cloud.resetPassword('nope');
  eq(r.ok, false, '형식 오류 재설정 거부'); eq(r.code, 'invalid-identifier', 'invalid-identifier');
  r = await Cloud.resetPassword('');
  eq(r.ok, false, '빈 값 거부');

  // 비밀번호 찾기 — 식별코드 (userCodeIndex 조회 → 이메일 미노출)
  const code1 = Logic.userCodeFromUid('uid-1');
  const beforeResets = fake.authState().sentResets.length;
  r = await Cloud.resetPassword(code1.toLowerCase());
  eq(r.ok, true, '식별코드로 재설정 메일 요청 성공'); eq(r.via, 'code', 'via=code'); eq(r.sent, true, 'sent=true');
  eq(fake.authState().sentResets.length, beforeResets + 1, '식별코드 경로에서 sendPasswordResetEmail 호출');
  check(r.message.indexOf('fan@example.com') === -1, '식별코드 경로 응답에 이메일 미노출');
  r = await Cloud.resetPassword('HA-0000-0000');
  eq(r.ok, false, '없는 식별코드 거부'); eq(r.code, 'code-not-found', 'code-not-found 코드');

  // Google 로그인
  r = await Cloud.signInWithGoogle(true);
  eq(r.ok, true, 'Google 로그인 성공');
  eq(r.user.uid, 'google-uid-1', 'Google uid');
  eq(r.user.alias, '구글유저', 'Google displayName → 닉네임(alias)');
  eq(r.user.provider, 'google', 'provider=google');
  eq(r.user.userCode, Logic.userCodeFromUid('google-uid-1'), 'Google 계정도 같은 HA-XXXX-XXXX 식별코드');
  eq(fake.get('users', 'google-uid-1').alias, '구글유저', 'Google 사용자 users/{uid} 문서 생성');
  await new Promise(function (res2) { setTimeout(res2, 20); });
  const gHash = Logic.userCodeResetHash(Logic.userCodeFromUid('google-uid-1'));
  check(!!fake.get('userCodeIndex', gHash), 'Google 계정도 userCodeIndex 동기화');
  eq(Shared.getAuthUid(), 'google-uid-1', 'Google 로그인 후 authUid 설정');

  fake.setGoogleMode('popup-blocked');
  r = await Cloud.signInWithGoogle(true);
  eq(r.ok, false, '팝업 차단 → ok:false'); eq(r.code, 'auth/popup-blocked', 'popup-blocked 코드');
  check(r.message.indexOf('팝업') !== -1, '팝업 차단 안내 문구', r.message);
  fake.setGoogleMode('operation-not-allowed');
  r = await Cloud.signInWithGoogle(true);
  eq(r.ok, false, 'Google 미사용 설정 → ok:false'); eq(r.code, 'auth/operation-not-allowed', 'operation-not-allowed 코드');
  check(r.message.indexOf('Google') !== -1 && r.message.indexOf('꺼져') !== -1, 'Google 미사용 안내 문구', r.message);
  fake.setGoogleMode('unauthorized-domain');
  r = await Cloud.signInWithGoogle(true);
  eq(r.ok, false, '승인 도메인 아님 → ok:false'); eq(r.code, 'auth/unauthorized-domain', 'unauthorized-domain 코드');
  check(r.message.indexOf('승인된 도메인') !== -1, '승인 도메인 안내 문구', r.message);
  fake.setGoogleMode(null);

  // 이메일/비밀번호 로그인이 콘솔에서 꺼져 있을 때 (operation-not-allowed) → 조용히 한국어 안내
  await Cloud.signOut();
  fake.setAuthOpMode('operation-not-allowed');
  r = await Cloud.signUp({ alias: '새알바', username: 'new_alba', email: 'new@example.com', password: 'secret1' });
  eq(r.ok, false, 'Auth 꺼짐 → 가입 ok:false'); eq(r.code, 'auth/operation-not-allowed', 'operation-not-allowed 코드');
  check(r.message.indexOf('이메일/비밀번호') !== -1 && r.message.indexOf('꺼져') !== -1, 'Auth 꺼짐 한국어 안내', r.message);
  r = await Cloud.signIn('fan@example.com', 'secret1', true);
  eq(r.ok, false, 'Auth 꺼짐 → 로그인 ok:false');
  check(r.message.indexOf('꺼져') !== -1, 'Auth 꺼짐 로그인 안내', r.message);
  fake.setAuthOpMode(null);

  section('10. 🛡️ 관리자 — isAdmin · 2차 비밀번호 해시(siteConfig/admin) · 신고 목록/처리 · 질문 삭제 · 공지/점검(siteConfig/status) · 질문권 보너스(users) · 규칙 미게시 안전');
  eq(Logic.isAdminUser(Cloud.getState().user), false, '로그아웃 상태 관리자 아님');
  eq((await Cloud.adminFetchReports()).code, 'forbidden', '비로그인 → 신고 목록 forbidden');
  eq((await Cloud.adminGetConfig()).code, 'forbidden', '비로그인 → 관리자 설정 forbidden');
  eq((await Cloud.deleteQuestion('q-answered')).code, 'forbidden', '비로그인 → 질문 삭제 forbidden');
  eq((await Cloud.adminGrantBonus('uid-1', 2)).code, 'forbidden', '비로그인 → 질문권 지급 forbidden');
  eq((await Cloud.adminSaveSiteStatus({ notice: 'x', noticeEnabled: true })).code, 'forbidden', '비로그인 → 공지 저장 forbidden');

  // 일반 계정(fan@example.com) — 여전히 관리자 아님
  r = await Cloud.signIn('fan@example.com', 'secret1', true);
  eq(r.ok, true, '일반 계정 로그인');
  eq(Logic.isAdminUser(Cloud.getState().user), false, '일반 이메일 계정은 관리자 아님');
  eq((await Cloud.adminFetchReports()).code, 'forbidden', '일반 계정 → 신고 목록 forbidden');
  eq((await Cloud.adminSetConfig(Logic.buildAdminConfig('2468', 'a'.repeat(32)))).code, 'forbidden', '일반 계정 → 관리자 설정 저장 forbidden');
  await Cloud.signOut();

  // siteConfig/status 구독 — 문서 없음 → 기본값(maintenance:false)
  eq(Cloud.getState().status.maintenance, false, 'status 문서 없음 → maintenance false');
  eq(Cloud.getState().status.noticeEnabled, false, 'status 문서 없음 → noticeEnabled false');

  // 관리자 계정 가입 (phjnsa0412@gmail.com)
  r = await Cloud.signUp({ alias: '관리자', username: 'admin_phj', email: 'PHJNSA0412@Gmail.com', password: 'secret1', keepLoggedIn: true });
  eq(r.ok, true, '관리자 계정 가입'); eq(r.user.email, Logic.ADMIN_EMAIL, '관리자 이메일 정규화');
  const adminUid = r.user.uid;
  eq(Logic.isAdminUser(Cloud.getState().user), true, '관리자 계정 isAdminUser true');

  // 2차 비밀번호 — 미설정 → 설정(솔트+SHA-256 해시만) → 검증
  let ares = await Cloud.adminGetConfig();
  eq(ares.ok, true, '관리자 설정 조회'); eq(ares.config.configured, false, '아직 2차 비밀번호 미설정');
  const saltC = Logic.generateAdminSalt();
  const cfgC = Logic.buildAdminConfig('2468', saltC, 1700000000000, Logic.ADMIN_EMAIL);
  ares = await Cloud.adminSetConfig(cfgC);
  eq(ares.ok, true, '2차 비밀번호 설정 저장'); eq(ares.config.configured, true, 'configured true');
  const storedAdmin = fake.get('siteConfig', 'admin');
  check(!!storedAdmin && storedAdmin.passHash === Logic.adminPassDigest('2468', storedAdmin.salt), 'siteConfig/admin 에 솔트+SHA-256 해시 저장');
  check(JSON.stringify(storedAdmin).indexOf('2468') === -1, 'siteConfig/admin 에 평문 비밀번호 없음');
  ares = await Cloud.adminGetConfig();
  eq(Logic.verifyAdminPassword('2468', ares.config), true, '저장된 해시로 2차 비밀번호 검증');
  eq(Logic.verifyAdminPassword('9999', ares.config), false, '틀린 2차 비밀번호 거부');

  // 신고 목록 · 미리보기 · 처리 완료 · 문제 글 삭제
  const beforeReports = fake.all('reports').length;
  await Cloud.report('reply', 'q-answered', '욕설/비하');
  await Cloud.report('question', 'q-waiting-other', '도배/광고');
  let repsC = await Cloud.adminFetchReports();
  eq(repsC.ok, true, '신고 목록 조회'); eq(repsC.reports.length, beforeReports + 2, '신고 2건 추가 수신');
  check(repsC.reports[0].createdAt >= repsC.reports[1].createdAt, '신고 최신순 정렬');
  eq(repsC.reports.some(function (x) { return x.targetType === 'reply' && x.targetId === 'q-answered' && x.reason === '욕설/비하'; }), true, '답장 신고 필드 매핑');
  const repReply = repsC.reports.find(function (x) { return x.targetId === 'q-answered' && x.targetType === 'reply'; });
  check(Logic.reportPreviewText(repReply, Cloud.getState().questions).text.startsWith('A. '), '답장 신고 미리보기');
  ares = await Cloud.adminDeleteReport(repReply.id);
  eq(ares.ok, true, '신고 처리 완료'); eq(fake.get('reports', repReply.id), undefined, 'reports 문서 삭제됨');
  repsC = await Cloud.adminFetchReports();
  eq(repsC.reports.length, beforeReports + 1, '신고 1건 줄어듦');
  ares = await Cloud.deleteQuestion('q-waiting-other');
  eq(ares.ok, true, '문제 글 삭제 성공'); eq(fake.get('questions', 'q-waiting-other'), undefined, 'questions 문서 삭제됨');
  check(!Cloud.getState().questions.some(function (q) { return q.id === 'q-waiting-other'; }), '상태에서도 질문 제거');

  // 공지 한 줄 배너 · 점검 모드 (siteConfig/status)
  ares = await Cloud.adminSaveSiteStatus({ notice: '  주말 이벤트 진행 중!  ', noticeEnabled: true, maintenance: false, maintenanceMessage: '점검 중입니다' });
  eq(ares.ok, true, '공지 배너 저장'); eq(fake.get('siteConfig', 'status').notice, '주말 이벤트 진행 중!', 'siteConfig/status.notice 저장');
  eq(fake.get('siteConfig', 'status').noticeEnabled, true, 'noticeEnabled true');
  eq(Logic.noticeBannerText(Cloud.getState().status), '주말 이벤트 진행 중!', '상태 status에 공지 반영');
  eq(Cloud.getState().status.maintenance, false, '점검 모드 OFF');
  ares = await Cloud.adminSaveSiteStatus({ notice: '주말 이벤트 진행 중!', noticeEnabled: true, maintenance: true, maintenanceMessage: '잠시 점검할게요' });
  eq(ares.ok, true, '점검 모드 켜기'); eq(fake.get('siteConfig', 'status').maintenance, true, 'maintenance true 저장');
  eq(Cloud.getState().status.maintenance, true, '상태 status.maintenance true');
  eq(Logic.maintenanceOverlayVisible(Cloud.getState().status, false), true, '일반 방문자 → 점검 오버레이');
  eq(Logic.maintenanceOverlayVisible(Cloud.getState().status, true), false, '관리자 → 오버레이 아님');
  eq(Logic.maintenanceMessageText(Cloud.getState().status), '잠시 점검할게요', '점검 문구 반영');
  ares = await Cloud.adminSaveSiteStatus({ notice: '', noticeEnabled: true, maintenance: false, maintenanceMessage: '점검 중입니다' });
  eq(ares.ok, true, '점검 끄기 저장'); eq(Cloud.getState().status.maintenance, false, 'maintenance false 반영'); eq(Cloud.getState().status.noticeEnabled, false, '문구 없는 공지 ON → OFF');

  // 질문권 지급 — 사용자 목록 · +2/+5/초기화 (users/{uid} bonusTickets · bonusNonce)
  fake.seed('users', 'uid-friend', { alias: '친구알바', username: 'friend1', email: 'friend@example.com', provider: 'password', createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z' });
  let usersC = await Cloud.adminFetchUsers();
  eq(usersC.ok, true, '사용자 목록 조회'); eq(usersC.users.length >= 2, true, '관리자+다른 사용자 포함');
  const friendC = usersC.users.find(function (u) { return u.uid === 'uid-friend'; });
  check(!!friendC && friendC.alias === '친구알바' && friendC.email === 'friend@example.com' && friendC.provider === 'password', '사용자 목록 필드(alias/email/provider)');
  eq(friendC.bonusTickets, 0, '초기 bonusTickets 0');
  ares = await Cloud.adminGrantBonus('uid-friend', 2);
  eq(ares.ok, true, '친구 +2 지급'); eq(ares.bonusTickets, 2, 'bonusTickets 2');
  eq(fake.get('users', 'uid-friend').bonusTickets, 2, 'users/{uid}.bonusTickets 저장');
  const nonce1 = fake.get('users', 'uid-friend').bonusNonce;
  check(typeof nonce1 === 'string' && nonce1.length > 0, 'users/{uid}.bonusNonce 저장');
  eq(fake.get('users', 'uid-friend').alias, '친구알바', '지급 시 프로필 필드 유지');
  ares = await Cloud.adminGrantBonus('uid-friend', 5);
  eq(ares.ok, true, '친구 +5 지급'); eq(fake.get('users', 'uid-friend').bonusTickets, 7, '+5 누적 → 7');
  check(fake.get('users', 'uid-friend').bonusNonce !== nonce1, '지급마다 새 nonce');
  ares = await Cloud.adminGrantBonus('uid-friend', 0);
  eq(ares.ok, true, '초기화 성공'); eq(fake.get('users', 'uid-friend').bonusTickets, 0, '초기화 bonusTickets 0');
  ares = await Cloud.adminGrantBonus('no-such-user', 2);
  eq(ares.ok, false, '없는 사용자 지급 거부'); eq(ares.code, 'not_found', 'not_found 코드');
  Shared.setTickets(2);
  ares = await Cloud.adminGrantBonus(adminUid, 5);
  eq(ares.ok, true, '관리자 본인 +5 지급');
  eq(Cloud.getState().bonus.bonusTickets, 5, '상태 bonus.bonusTickets 5');
  eq(Cloud.getState().bonus.bonusNonce, ares.bonusNonce, '상태 bonus.bonusNonce 일치');
  let bonusSync = Logic.computeBonusSync(null, Cloud.getState().bonus, Shared.getTickets());
  eq(bonusSync.tickets, 7, '질문권 2 + 보너스 5 = 7'); eq(bonusSync.reason, 'granted', 'reason granted');
  Shared.setTickets(bonusSync.tickets); Shared.setBonusApplied(adminUid, bonusSync.applied);
  bonusSync = Logic.computeBonusSync(Shared.getBonusApplied(adminUid), Cloud.getState().bonus, Shared.getTickets());
  eq(bonusSync.changed, false, '같은 nonce 두 번 반영 안 함');

  // 규칙 미게시(permission-denied) → 던지지 않고 한국어 안내 결과로 (관리자 패널 안내에 사용)
  fake.setFail('reports', 'permission-denied');
  ares = await Cloud.adminFetchReports();
  eq(ares.ok, false, 'permission-denied → ok:false'); eq(ares.code, 'permission', 'code permission');
  check(ares.message.indexOf('firestore.rules') !== -1 && ares.message.indexOf('게시') !== -1, '규칙 게시 안내 메시지', ares.message);
  fake.setFail('reports', null);
  fake.setFail('siteConfig', 'permission-denied');
  ares = await Cloud.adminSetConfig(cfgC);
  eq(ares.ok, false, '관리자 설정 permission-denied → ok:false'); eq(ares.code, 'permission', '설정 permission 코드');
  fake.setFail('siteConfig', null);

  // ════════════════════════════════════════════════════════════════════
  section('12. 🎨 v1.1 — 손그림 질문(kind) · 손그림 답장 · 60초 점유 만료 · 질문 취소(canceled) · 중복 환불 방지');
  await Cloud.signOut();
  Shared.setAuthUid(null);
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  Shared.setTickets(2);
  const fdb = fake.firebase.initializeApp(CONFIG.firebaseConfig).firestore();
  const meC = Cloud.getClientId();

  // 손그림 질문 생성 → Firestore 문서 kind:'drawing'
  res = await Cloud.addQuestion('이치카를 귀엽게 그려줘!', { kind: 'drawing' });
  eq(res.ok, true, '손그림 질문 생성 성공'); eq(res.question.kind, 'drawing', '반환 질문 kind=drawing');
  eq(fake.get('questions', res.question.id).kind, 'drawing', 'Firestore 저장 kind=drawing');
  eq(fake.get('questions', res.question.id).status, 'waiting', '손그림 질문 waiting');
  eq(Cloud.getState().questions.find(q => q.id === res.question.id).kind, 'drawing', '상태 매핑 kind=drawing');
  // kind 없는 기존 문서는 text 로 하위 호환
  eq(Cloud.getState().questions.find(q => q.id === 'q-answered').kind, 'text', 'kind 없는 기존 문서 → text');

  // 다른 사람이 올린 손그림 질문 → 점유 → 손그림 답장
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await fdb.collection('questions').doc('q-draw-cloud').set({
    text: '고양이 그려줘', kind: 'drawing', createdAt: Date.now(), status: 'waiting', askedBy: 'other-draw', claim: null, reply: null
  });
  Shared.setTickets(2);
  let claimDraw = await Cloud.claimQuestion('q-draw-cloud');
  eq(claimDraw.ok, true, '손그림 질문 점유 성공');
  const cImage = 'data:image/webp;base64,' + 'A'.repeat(120);
  const cStrokes = Logic.compactStrokes([{ color: '#ec4899', size: 6, points: [[20, 20], [200, 150], [380, 260]] }]);
  const cStrokesJson = JSON.stringify(cStrokes);
  const cTicketsBefore = Shared.getTickets();
  res = await Cloud.answerQuestion('q-draw-cloud', '', { drawing: { data: cImage, caption: '냥이 완성 🐱', strokes: cStrokes } });
  eq(res.ok, true, '손그림 답장 전송 성공'); eq(res.ticketGained, 1, '손그림 답장도 질문권 +1'); eq(Shared.getTickets(), cTicketsBefore + 1, '티켓 +1 반영');
  const savedDraw = fake.get('questions', 'q-draw-cloud');
  eq(savedDraw.status, 'answered', 'Firestore status=answered');
  eq(savedDraw.reply.drawingData, cImage, 'reply.drawingData 저장');
  eq(savedDraw.reply.drawingCaption, '냥이 완성 🐱', 'reply.drawingCaption 저장');
  eq(savedDraw.reply.drawingStrokes, cStrokesJson, 'reply.drawingStrokes(JSON) 저장');
  eq(savedDraw.reply.text, '냥이 완성 🐱', 'reply.text = 캡션');
  eq(savedDraw.claim, null, '답장 후 claim 해제');
  check(JSON.stringify(savedDraw.reply).length < 200000, '손그림 답장 문서가 Firestore 한도 내');
  const mappedDraw = Cloud.getState().questions.find(q => q.id === 'q-draw-cloud');
  eq(mappedDraw.kind, 'drawing', '상태 매핑 손그림 질문 kind=drawing');
  eq(mappedDraw.reply.drawingData, cImage, 'mapDoc reply.drawingData 매핑');
  eq(mappedDraw.reply.drawingCaption, '냥이 완성 🐱', 'mapDoc reply.drawingCaption 매핑');
  eq(mappedDraw.reply.drawingStrokes, cStrokesJson, 'mapDoc reply.drawingStrokes 매핑');
  check(Logic.sortFeed(Cloud.getState().questions, 'latest').some(q => q.id === 'q-draw-cloud'), '손그림 답장이 피드 정렬에 포함');

  // 잘못된 손그림 페이로드는 저장 전 거부
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await fdb.collection('questions').doc('q-draw-cloud-bad').set({
    text: '잘못된 그림', kind: 'drawing', createdAt: Date.now(), status: 'waiting', askedBy: 'other-draw2', claim: null, reply: null
  });
  await Cloud.claimQuestion('q-draw-cloud-bad');
  res = await Cloud.answerQuestion('q-draw-cloud-bad', '', { drawing: { data: 'data:image/svg+xml;base64,AAAA', caption: '', strokes: cStrokes } });
  eq(res.ok, false, 'SVG data URL 손그림 답장 거부'); eq(res.code, 'bad_image', '코드 bad_image');
  eq(fake.get('questions', 'q-draw-cloud-bad').status, 'waiting', '거부 시 질문은 waiting 유지');
  await Cloud.releaseClaim('q-draw-cloud-bad');

  // ⏱️ 60초 점유 만료 경계 — 55초 전 점유는 유효(빼앗기 거부) · 65초 전 점유는 만료(가져오기 성공)
  await fdb.collection('questions').doc('q-claim-ttl').set({
    text: '60초 TTL 테스트', kind: 'text', createdAt: Date.now(), status: 'waiting', askedBy: 'other-ttl',
    claim: { by: 'other-helper', alias: '알바 #999', at: Date.now() - 55000 }, reply: null
  });
  res = await Cloud.claimQuestion('q-claim-ttl');
  eq(res.ok, false, '55초 전 점유는 아직 유효 → 빼앗기 거부'); eq(res.code, 'claimed', '코드 claimed');
  await fdb.collection('questions').doc('q-claim-ttl').update({ claim: { by: 'other-helper', alias: '알바 #999', at: Date.now() - 65000 } });
  res = await Cloud.claimQuestion('q-claim-ttl');
  eq(res.ok, true, '65초 전 점유(60초 TTL 만료)는 가져오기 성공');
  eq(fake.get('questions', 'q-claim-ttl').claim.by, meC, '새 점유자로 기록');

  // ⏳ 3분 대기 질문 취소(canceled) + 질문권 1회 환불
  Shared.setCooldowns({ lastQuestionAt: 0, lastReplyAt: 0 });
  await fdb.collection('questions').doc('q-cancel-me').set({
    text: '3분 넘게 대기한 내 질문', kind: 'text', createdAt: Date.now() - 181000, status: 'waiting', askedBy: meC, claim: null, reply: null
  });
  await fdb.collection('questions').doc('q-cancel-other').set({
    text: '남의 질문', kind: 'text', createdAt: Date.now() - 181000, status: 'waiting', askedBy: 'someone-else', claim: null, reply: null
  });
  await fdb.collection('questions').doc('q-cancel-early').set({
    text: '아직 3분 안 된 내 질문', kind: 'text', createdAt: Date.now() - 60000, status: 'waiting', askedBy: meC, claim: null, reply: null
  });
  res = await Cloud.cancelQuestion('q-cancel-other');
  eq(res.ok, false, '남의 질문 취소 거부'); eq(res.code, 'not_owner', '코드 not_owner');
  res = await Cloud.cancelQuestion('q-cancel-early');
  eq(res.ok, false, '3분 전 질문 취소 거부'); eq(res.code, 'not_elapsed', '코드 not_elapsed');
  const cancelTicketsBefore = Shared.getTickets();
  res = await Cloud.cancelQuestion('q-cancel-me');
  eq(res.ok, true, '3분 지난 내 질문 취소 성공'); eq(res.refunded, true, '질문권 환불'); eq(res.gained, 1, '환불 +1');
  eq(Shared.getTickets(), Math.min(10, cancelTicketsBefore + 1), '티켓 +1 반영');
  const savedCancel = fake.get('questions', 'q-cancel-me');
  eq(savedCancel.status, 'canceled', 'Firestore status=canceled'); check(typeof savedCancel.canceledAt === 'number', 'canceledAt 기록'); eq(savedCancel.claim, null, 'claim null'); eq(savedCancel.reply, null, 'reply null');
  const mappedCancel = Cloud.getState().questions.find(q => q.id === 'q-cancel-me');
  eq(mappedCancel.status, 'canceled', 'mapDoc status=canceled 매핑');
  check(!Logic.sortFeed(Cloud.getState().questions, 'latest').some(q => q.id === 'q-cancel-me'), '취소된 질문은 피드에서 제외');
  check(!Cloud.getState().questions.some(q => q.id === 'q-cancel-me' && q.status === 'waiting'), '취소된 질문은 대기실에서 제외');
  const cancelTicketsAfter = Shared.getTickets();
  res = await Cloud.cancelQuestion('q-cancel-me');
  eq(res.ok, false, '이미 취소된 질문 재취소 거부'); eq(res.code, 'not_waiting', '코드 not_waiting');
  eq(Shared.getTickets(), cancelTicketsAfter, '재취소 시 추가 환불 없음');
  check(Shared.refundOnce('q-cancel-me').refunded === false, '같은 질문 id 환불 재시도 차단');
  eq(Shared.getTickets(), cancelTicketsAfter, '중복 환불 방지 후 티켓 유지');

  section('11. 정리');
  Cloud._teardown();
  eq(fake.stats().subs, 0, 'teardown 후 구독 해제');

  console.log('\n════════════════════════════════════════');
  console.log('통과: ' + passed + '  실패: ' + failures.length);
  if (failures.length) {
    console.log('실패 목록:');
    failures.forEach(function (f) { console.log('  - ' + f); });
    process.exit(1);
  }
  console.log('모든 실시간(Firebase) 로직 테스트 통과 ✅');
  process.exit(0);
})().catch(function (err) {
  console.error('테스트 실행 오류:', err);
  process.exit(1);
});
