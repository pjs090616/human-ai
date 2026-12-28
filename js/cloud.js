/*
 * 휴먼AI — 실시간 Firebase Firestore 저장소 (무료 Spark 플랜)
 * ------------------------------------------------------------------
 * js/config.js 의 firebaseConfig.projectId / apiKey 가 채워지면 앱이 자동으로 이 저장소를 사용한다.
 *   - Firebase JS SDK(compat)를 gstatic CDN 에서 동적으로 불러온다 (CDN 이 막혀도 다른 코드는 영향 없음).
 *   - questions 컬렉션을 onSnapshot 으로 실시간 구독 → 새 질문·점유(claim)·답장·투표가 모든 사용자에게 즉시 반영.
 *   - 점유(claim)와 답장은 트랜잭션으로 충돌을 줄이고, 투표는 FieldValue.increment 로 원자적으로 증감한다.
 *   - reports 컬렉션은 create 전용(공개 읽기 불가) — firestore.rules 참고.
 *   - 메서드 계약은 js/store.js 의 DemoStore 와 100% 동일하다.
 */
(function (root, factory) {
  var isNode = typeof module !== 'undefined' && module.exports;
  var Logic = (root && root.HumanAILogic) || (isNode ? require('./logic.js') : null);
  var Shared = (root && root.HumanAIStore && root.HumanAIStore.Shared) || (isNode ? require('./store.js').Shared : null);
  var api = factory(root, Logic, Shared);
  if (isNode) module.exports = api;
  if (root) root.HumanAICloud = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root, Logic, Shared) {
  'use strict';

  function makeError(code, message) {
    var e = new Error(message || code);
    e.code = code;
    return e;
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var existing = root.document.querySelector('script[data-humanai-sdk="' + src + '"]');
      if (existing && existing.dataset.loaded === '1') { resolve(); return; }
      var s = root.document.createElement('script');
      s.src = src;
      s.async = true;
      s.setAttribute('data-humanai-sdk', src);
      s.onload = function () { s.dataset.loaded = '1'; resolve(); };
      s.onerror = function () { reject(makeError('sdk_load_failed', 'Firebase SDK 를 불러오지 못했어요. 네트워크를 확인해 주세요.')); };
      root.document.head.appendChild(s);
    });
  }

  function mapDoc(doc) {
    var data = doc.data() || {};
    var reply = data.reply || null;
    if (reply) {
      var v = reply.votes || {};
      reply = {
        text: String(reply.text || ''),
        alias: String(reply.alias || '알바'),
        authorId: String(reply.authorId || ''),
        createdAt: Number(reply.createdAt) || 0,
        votes: { fooled: Math.max(0, Number(v.fooled) || 0), human: Math.max(0, Number(v.human) || 0) }
      };
      if (typeof data.reply.drawingData === 'string' && data.reply.drawingData) reply.drawingData = data.reply.drawingData;
      if (typeof data.reply.drawingCaption === 'string') reply.drawingCaption = data.reply.drawingCaption;
      if (typeof data.reply.drawingStrokes === 'string' && data.reply.drawingStrokes) reply.drawingStrokes = data.reply.drawingStrokes;
    }
    var claim = data.claim || null;
    if (claim) {
      claim = { by: String(claim.by || ''), alias: String(claim.alias || ''), at: Number(claim.at) || 0 };
    }
    var status = data.status === 'answered' ? 'answered' : (data.status === 'canceled' ? 'canceled' : 'waiting');
    return {
      id: doc.id,
      text: String(data.text || ''),
      kind: data.kind === 'drawing' ? 'drawing' : 'text',
      createdAt: Number(data.createdAt) || 0,
      status: status,
      askedBy: String(data.askedBy || ''),
      canceledAt: Number(data.canceledAt) || 0,
      claim: claim,
      reply: reply
    };
  }

  var listeners = new Set();
  var db = null;
  var fb = null;
  var unsubSnap = null;
  var questions = [];
  var ready = false;
  var lastError = null;
  var invitedCountCache = null;
  var auth = null;
  var authUser = null;
  var authUserName = '';
  var authProvider = 'password';
  var authUnsub = null;
  var lastUserCodeSyncKey = '';
  var authKeepSignedOut = false;
  var statusUnsub = null;
  var siteStatus = Logic.defaultSiteStatus();
  var siteStatusLoaded = false;
  var userBonus = null;

  function clientId() { return Shared.getEffectiveId(); }

  // ── 👤 Firebase Auth (Email/Password + Google) 보조
  function authPersistence(keep) {
    try {
      var P = fb && fb.auth && fb.auth.Auth && fb.auth.Auth.Persistence;
      if (!auth || !P || typeof auth.setPersistence !== 'function') return Promise.resolve();
      return Promise.resolve(auth.setPersistence(keep !== false ? P.LOCAL : P.SESSION)).catch(function () { /* 무시 */ });
    } catch (e) { return Promise.resolve(); }
  }

  function publicUser() {
    if (!authUser) return null;
    return {
      uid: authUser.uid,
      email: authUser.email || '',
      username: authUserName || '',
      alias: authUser.displayName || Shared.getAlias(),
      userCode: Logic.userCodeFromUid(authUser.uid),
      provider: authProvider
    };
  }

  function authFail(err) {
    var code = (err && err.code) ? String(err.code) : 'auth/unknown';
    var message = Logic.authErrorMessage(code);
    if (err && err.code && err.code.indexOf('humanai/') === 0) {
      code = err.code.replace('humanai/', '');
      message = err.message;
    }
    return { ok: false, code: code, message: message };
  }

  // 식별코드 → 이메일 인덱스 userCodeIndex/{codeHash} 를 best-effort 로 저장 (실패해도 로그인을 막지 않음)
  function syncUserCodeIndex(user) {
    try {
      if (!user || !db) return Promise.resolve(false);
      var uid = String(user.uid || '');
      var email = Logic.normalizeEmail(user.email || '');
      if (!uid || !email) return Promise.resolve(false);
      var code = Logic.userCodeFromUid(uid);
      var codeHash = Logic.userCodeResetHash(code);
      if (!codeHash || codeHash.length !== 64) return Promise.resolve(false);
      var doc = { uid: uid, email: email, updatedAt: new Date().toISOString() };
      return Promise.resolve(db.collection(Logic.USER_CODE_INDEX_COLLECTION).doc(codeHash).set(doc))
        .then(function () { return true; }, function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  function scheduleUserCodeSync(user) {
    try {
      var key = String((user && user.uid) || '') + '|' + Logic.normalizeEmail((user && user.email) || '');
      if (key === '|' || key === lastUserCodeSyncKey) return;
      lastUserCodeSyncKey = key;
      syncUserCodeIndex(user).then(function (ok) { if (!ok && lastUserCodeSyncKey === key) lastUserCodeSyncKey = ''; }, function () {});
    } catch (e) { /* 무시 */ }
  }

  function loadUserProfile(user) {
    if (!user || !db) return Promise.resolve();
    return Promise.resolve(db.collection('users').doc(user.uid).get()).then(function (snap) {
      if (snap && snap.exists) {
        var d = (snap.data && snap.data()) || {};
        userBonus = (d.bonusNonce || d.bonusTickets != null)
          ? { bonusTickets: Math.max(0, Math.floor(Number(d.bonusTickets) || 0)), bonusNonce: String(d.bonusNonce || '') }
          : null;
        if (d.username) authUserName = String(d.username);
        if (d.alias) Shared.setAlias(String(d.alias));
        if (d.alias && typeof user.updateProfile === 'function' && user.displayName !== d.alias) {
          try { Promise.resolve(user.updateProfile({ displayName: String(d.alias) })).catch(function () {}); } catch (e) { /* ignore */ }
        }
      } else if (user.displayName) {
        userBonus = null;
        Shared.setAlias(user.displayName);
      }
      notify();
    }).catch(function () {
      if (user.displayName) Shared.setAlias(user.displayName);
      notify();
    });
  }

  function notify() {
    var snapshot = CloudStore.getState();
    listeners.forEach(function (cb) {
      try { cb(snapshot); } catch (e) { /* ignore listener error */ }
    });
  }

  function mapCloudError(err) {
    var code = err && err.code;
    if (code === 'permission-denied') {
      return { ok: false, code: 'permission', message: '권한이 없어요. firestore.rules 보안 규칙을 확인해 주세요.' };
    }
    if (code === 'unavailable' || code === 'failed-precondition') {
      return { ok: false, code: 'offline', message: '연결이 불안정해요. 잠시 후 다시 시도해 주세요.' };
    }
    if (err && err.code && typeof err.code === 'string' && err.code.indexOf('humanai/') === 0) {
      return { ok: false, code: err.code.replace('humanai/', ''), message: err.message };
    }
    return { ok: false, code: 'error', message: (err && err.message) || '알 수 없는 오류가 났어요.' };
  }

  // 🛡️ 관리자(phjnsa0412@gmail.com) 확인 — 클라이언트 UI 용. 실제 권한은 Firestore 규칙 isAdmin() 이 최종 결정한다.
  function currentUserIsAdmin() {
    return Logic.isAdminUser(publicUser());
  }

  function adminForbidden() {
    return { ok: false, code: 'forbidden', message: '관리자 계정에서만 사용할 수 있어요.' };
  }

  // 보안 규칙 미게시(permission-denied) → 관리자 패널 안에 보여 줄 까끔한 한국어 안내 (throw 하지 않음)
  function mapAdminError(err) {
    var m = mapCloudError(err);
    if (m.code === 'permission') {
      return {
        ok: false, code: 'permission',
        message: 'Firestore 보안 규칙이 아직 게시되지 않아 관리자 기능을 불러올 수 없어요. Firebase Console → Firestore → 규칙 탭에 최신 firestore.rules 를 붙여넣고 [게시]한 뒤 다시 시도해 주세요.'
      };
    }
    return m;
  }

  var CloudStore = {
    mode: 'firebase',
    startedAt: Date.now(),

    init: function (config, injectedFirebase) {
      Shared.setIdentityMode(true); // 실시간 모드: 브라우저에 영구 저장되는 익명 ID
      invitedCountCache = Shared.getInvitedCount();
      var cfg = (config && config.firebaseConfig) || {};
      if (!Logic.isFirebaseConfig(cfg)) {
        return Promise.reject(makeError('bad_config', 'firebaseConfig 가 비어 있어요.'));
      }
      var version = (config && config.sdkVersion) || '10.12.2';
      var base = 'https://www.gstatic.com/firebasejs/' + version + '/';

      var sdkPromise;
      if (injectedFirebase) {
        sdkPromise = Promise.resolve(injectedFirebase);
      } else if (root.firebase && root.firebase.initializeApp && root.firebase.firestore) {
        sdkPromise = Promise.resolve(root.firebase);
      } else {
        sdkPromise = loadScript(base + 'firebase-app-compat.js')
          .then(function () { return loadScript(base + 'firebase-firestore-compat.js'); })
          .then(function () { return loadScript(base + 'firebase-auth-compat.js'); })
          .then(function () { return root.firebase; });
      }

      return sdkPromise.then(function (sdk) {
        if (!sdk || !sdk.initializeApp) throw makeError('sdk_load_failed', 'Firebase SDK 를 초기화하지 못했어요.');
        fb = sdk;
        var app;
        if (fb.apps && fb.apps.length) app = fb.apps[0];
        else app = fb.initializeApp(cfg);
        db = (app && typeof app.firestore === 'function') ? app.firestore() : fb.firestore();
        if (!db) db = fb.firestore();

        // ── Firebase Auth (Email/Password · Google) — SDK에 auth 가 있을 때만 활성화
        try {
          if (fb.auth && typeof fb.auth === 'function') {
            auth = (app && typeof app.auth === 'function') ? app.auth() : fb.auth();
            if (auth && typeof auth.onAuthStateChanged === 'function') {
              authUnsub = auth.onAuthStateChanged(function (user) {
                authUser = user || null;
                if (user) {
                  Shared.setAuthUid(user.uid, true);
                  authProvider = (user.providerData && user.providerData[0] && user.providerData[0].providerId === 'google.com') ? 'google' : 'password';
                  if (user.displayName) Shared.setAlias(user.displayName);
                  scheduleUserCodeSync(user);
                  loadUserProfile(user);
                } else {
                  authUserName = '';
                  authProvider = 'password';
                  userBonus = null;
                  if (authKeepSignedOut) authKeepSignedOut = false;
                  else Shared.setAuthUid(null);
                }
                notify();
              });
            }
          }
        } catch (e) { auth = null; }
        authKeepSignedOut = false;


        return new Promise(function (resolve, reject) {
          var settled = false;
          var query = db.collection('questions').orderBy('createdAt', 'desc').limit(100);
          unsubSnap = query.onSnapshot(function (snap) {
            questions = [];
            snap.forEach(function (doc) { questions.push(mapDoc(doc)); });
            ready = true;
            lastError = null;
            if (!settled) { settled = true; resolve(CloudStore.getState()); }
            else notify();
          }, function (err) {
            lastError = mapCloudError(err);
            if (!settled) {
              settled = true;
              try { if (unsubSnap) unsubSnap(); } catch (e) { /* ignore */ }
              unsubSnap = null;
              reject(err);
            } else notify();
          });

          // 📢 공지 배너 · 🛠️ 점검 모드 — siteConfig/status 실시간 구독 (누구나 읽기)
          // 규칙이 아직 게시되지 않았거나 오류가 나도 앱을 멈추지 않고 '공지/점검 없음'으로 안전하게 둔다.
          try {
            statusUnsub = db.collection(Logic.SITE_CONFIG_COLLECTION).doc(Logic.SITE_STATUS_DOC).onSnapshot(function (docSnap) {
              var data = (docSnap && docSnap.exists && typeof docSnap.data === 'function') ? docSnap.data() : null;
              siteStatus = Logic.normalizeSiteStatus(data);
              siteStatusLoaded = true;
              notify();
            }, function () {
              siteStatusLoaded = true;
              notify();
            });
          } catch (e) { /* ignore */ }
        });
      });
    },

    subscribe: function (cb) {
      listeners.add(cb);
      return function () { listeners.delete(cb); };
    },

    getClientId: function () { return clientId(); },

    getState: function () {
      return {
        mode: 'firebase',
        questions: questions,
        reports: [],
        myVotes: Shared.getMyVotes(),
        cooldowns: Shared.getCooldowns(),
        alias: Shared.getAlias(),
        tickets: Shared.getTickets(),
        invitedCount: invitedCountCache != null ? invitedCountCache : Shared.getInvitedCount(),
        user: publicUser(),
        status: siteStatus,
        bonus: userBonus,
        ready: ready,
        error: lastError
      };
    },

    // ── 👤 Auth 공개 메서드 (계약: 결과 객체 { ok, ... } 로 항상 resolve, throw 하지 않음)
    hasAuth: function () { return !!auth; },

    signUp: function (input) {
      if (!auth) return Promise.resolve({ ok: false, code: 'auth/unavailable', message: Logic.authErrorMessage('auth/unavailable') });
      var o = input || {};
      var v = Logic.validateSignup(o);
      if (!v.ok) return Promise.resolve({ ok: false, code: 'invalid-input', message: v.error, fieldErrors: v.errors });
      var alias = v.values.alias, username = v.values.username, email = v.values.email;
      var password = String(o.password == null ? '' : o.password);
      var keep = o.keepLoggedIn !== false;
      var nowIso = new Date().toISOString();
      return authPersistence(keep).then(function () {
        if (!username) return null;
        return Promise.resolve(db.collection('accountIndex').doc(username).get()).then(function (snap) {
          if (snap && snap.exists) throw makeError('humanai/username-taken', '이미 사용 중인 아이디예요.');
          return null;
        }).catch(function (err) {
          if (err && err.code === 'humanai/username-taken') throw err;
          return null; // accountIndex 조회 실패(규칙 미게시 등)는 가입을 막지 않음
        });
      }).then(function () {
        return auth.createUserWithEmailAndPassword(email, password);
      }).then(function (cred) {
        var user = (cred && cred.user) || auth.currentUser;
        if (!user) throw makeError('auth/unknown', '회원가입에 실패했어요.');
        authUser = user;
        authUserName = username || '';
        authProvider = 'password';
        var tasks = [];
        try {
          if (typeof user.updateProfile === 'function') tasks.push(Promise.resolve(user.updateProfile({ displayName: alias })).catch(function () {}));
        } catch (e) { /* ignore */ }
        if (username) tasks.push(Promise.resolve(db.collection('accountIndex').doc(username).set({ uid: user.uid, loginId: username, email: email, createdAt: nowIso })).catch(function () {}));
        tasks.push(Promise.resolve(db.collection('users').doc(user.uid).set({ alias: alias, username: username || '', email: email, provider: 'password', createdAt: nowIso, updatedAt: nowIso })).catch(function () {}));
        return Promise.all(tasks).then(function () {
          Shared.setAuthUid(user.uid, keep);
          Shared.setAlias(alias);
          userBonus = null;
          scheduleUserCodeSync(user);
          notify();
          return { ok: true, user: publicUser() };
        });
      }).catch(function (err) { return authFail(err); });
    },

    signIn: function (identifier, password, keepLoggedIn) {
      if (!auth) return Promise.resolve({ ok: false, code: 'auth/unavailable', message: Logic.authErrorMessage('auth/unavailable') });
      var p = Logic.parseLoginIdentifier(identifier);
      if (!p.value) return Promise.resolve({ ok: false, code: 'invalid-input', message: '아이디 또는 이메일을 입력해 주세요.' });
      if (p.kind === 'username' && !Logic.isValidUsername(p.value)) return Promise.resolve({ ok: false, code: 'invalid-username', message: '아이디는 3~20자의 영문 소문자, 숫자, 밑줄(_), 점(.), 하이픈(-)만 쓸 수 있어요.' });
      if (p.kind === 'email' && !Logic.isValidEmail(p.value)) return Promise.resolve({ ok: false, code: 'auth/invalid-email', message: Logic.authErrorMessage('auth/invalid-email') });
      if (!Logic.isValidPassword(password)) return Promise.resolve({ ok: false, code: 'auth/weak-password', message: '비밀번호는 6자 이상으로 입력해 주세요.' });
      var keep = keepLoggedIn !== false;
      return authPersistence(keep).then(function () {
        if (p.kind === 'email') return p.value;
        return Promise.resolve(db.collection('accountIndex').doc(p.value).get()).then(function (snap) {
          var email = (snap && snap.exists) ? Logic.normalizeEmail(((snap.data && snap.data()) || {}).email || '') : '';
          if (!email) throw makeError('humanai/invalid-credential', Logic.authErrorMessage('auth/invalid-credential'));
          return email;
        }).catch(function (err) {
          if (err && err.code === 'humanai/invalid-credential') throw err;
          throw makeError('humanai/lookup-failed', '아이디로 로그인하려면 Firestore 규칙(accountIndex)이 게시되어 있어야 해요. 이메일로 로그인해 보세요.');
        });
      }).then(function (email) {
        return auth.signInWithEmailAndPassword(email, password);
      }).then(function (cred) {
        var user = (cred && cred.user) || auth.currentUser;
        authUser = user || null;
        if (user) {
          Shared.setAuthUid(user.uid, keep);
          authProvider = 'password';
          scheduleUserCodeSync(user);
          return loadUserProfile(user).then(function () { notify(); return { ok: true, user: publicUser() }; });
        }
        return { ok: true, user: publicUser() };
      }).catch(function (err) { return authFail(err); });
    },

    // Google 로그인 — popup 차단 · operation-not-allowed · unauthorized-domain 도 결과 객체로 조용히 처리
    signInWithGoogle: function (keepLoggedIn) {
      if (!auth) return Promise.resolve({ ok: false, code: 'auth/unavailable', message: Logic.authErrorMessage('auth/unavailable') });
      if (!fb.auth || typeof fb.auth.GoogleAuthProvider !== 'function') return Promise.resolve({ ok: false, code: 'auth/unavailable', message: Logic.authErrorMessage('auth/unavailable') });
      var provider = new fb.auth.GoogleAuthProvider();
      var keep = keepLoggedIn !== false;
      return authPersistence(keep).then(function () {
        return auth.signInWithPopup(provider);
      }).then(function (cred) {
        var user = (cred && cred.user) || auth.currentUser;
        if (!user) throw makeError('auth/unknown', 'Google 로그인에 실패했어요.');
        authUser = user;
        authProvider = 'google';
        authUserName = '';
        var alias = user.displayName || '';
        if (!alias || !Logic.validateAlias(alias).ok) alias = Logic.generateAlias();
        Shared.setAuthUid(user.uid, keep);
        Shared.setAlias(alias);
        userBonus = null;
        scheduleUserCodeSync(user);
        var nowIso = new Date().toISOString();
        var tasks = [Promise.resolve(db.collection('users').doc(user.uid).get().then(function (snap) {
          var d = (snap && snap.exists) ? ((snap.data && snap.data()) || {}) : null;
          if (d && d.alias) return;
          return db.collection('users').doc(user.uid).set({
            alias: alias, username: '', email: Logic.normalizeEmail(user.email || ''), provider: 'google', createdAt: nowIso, updatedAt: nowIso
          });
        }).catch(function () {}))];
        return Promise.all(tasks).then(function () { notify(); return { ok: true, user: publicUser() }; });
      }).catch(function (err) {
        var code = (err && err.code) ? String(err.code) : '';
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
          return { ok: false, code: code, message: 'Google 로그인 창이 닫혔어요. 다시 시도해 주세요.' };
        }
        if (code === 'auth/popup-blocked') {
          return { ok: false, code: code, message: '팝업이 차단됐어요. 브라우저에서 팝업을 허용한 뒤 다시 시도해 주세요.' };
        }
        if (code === 'auth/unauthorized-domain') {
          return { ok: false, code: code, message: '이 사이트 주소가 Firebase Auth 승인 도메인에 없어 Google 로그인을 쓸 수 없어요. Firebase Console → Authentication → Settings → 승인된 도메인에 pjs090616.github.io 를 추가해 주세요.' };
        }
        if (code === 'auth/operation-not-allowed') {
          return { ok: false, code: code, message: 'Firebase 콘솔에서 Google 로그인이 아직 꺼져 있어요. Authentication → Sign-in method 에서 Google 을 사용 설정해 주세요.' };
        }
        return authFail(err);
      });
    },

    signOut: function () {
      if (!auth) { Shared.setAuthUid(null); return Promise.resolve({ ok: true }); }
      authKeepSignedOut = true;
      return Promise.resolve(auth.signOut()).then(function () {
        authUser = null; authUserName = ''; authProvider = 'password';
        Shared.setAuthUid(null);
        notify();
        return { ok: true };
      }).catch(function (err) { authKeepSignedOut = false; return authFail(err); });
    },

    // 비밀번호 찾기: 이메일 → sendPasswordResetEmail / 식별코드(HA-XXXX-XXXX) → userCodeIndex 조회 후 발송(이메일은 화면에 노출하지 않음)
    resetPassword: function (identifier) {
      if (!auth) return Promise.resolve({ ok: false, code: 'auth/unavailable', message: Logic.authErrorMessage('auth/unavailable') });
      var raw = String(identifier == null ? '' : identifier).trim();
      var p = Logic.parseResetIdentifier(raw);
      if (p.kind === 'empty') return Promise.resolve({ ok: false, code: 'empty-reset', message: '이메일 또는 식별코드를 입력해 주세요.' });
      if (p.kind === 'email') {
        if (!Logic.isValidEmail(p.value)) return Promise.resolve({ ok: false, code: 'invalid-email', message: Logic.authErrorMessage('auth/invalid-email') });
        return Promise.resolve(auth.sendPasswordResetEmail(p.value)).then(function () {
          return { ok: true, sent: true, via: 'email', message: '비밀번호 재설정 메일을 보냈어요. 받은편지함을 확인해 주세요.' };
        }).catch(function (err) { return authFail(err); });
      }
      if (p.kind === 'code') {
        var codeHash = Logic.userCodeResetHash(p.value);
        return Promise.resolve(db.collection(Logic.USER_CODE_INDEX_COLLECTION).doc(codeHash).get()).then(function (snap) {
          var email = (snap && snap.exists) ? String(((snap.data && snap.data()) || {}).email || '') : '';
          if (!email) throw makeError('humanai/code-not-found', '해당 식별코드로 가입된 계정을 찾지 못했어요. 식별코드를 확인하거나 이메일로 다시 시도해 주세요.');
          return Promise.resolve(auth.sendPasswordResetEmail(email)).then(function () {
            return { ok: true, sent: true, via: 'code', message: '가입된 이메일로 비밀번호 재설정 메일을 보냈어요. 받은편지함을 확인해 주세요.' };
          });
        }).catch(function (err) {
          if (err && err.code && String(err.code).indexOf('humanai/') === 0) return authFail(err);
          return { ok: false, code: err && err.code ? err.code : 'unknown', message: '비밀번호 재설정에 실패했어요. ' + Logic.authErrorMessage(err && err.code) };
        });
      }
      return Promise.resolve({ ok: false, code: 'invalid-identifier', message: '이메일 또는 식별코드(HA-XXXX-XXXX)를 입력해 주세요.' });
    },

    addQuestion: function (text, opts) {
      var now = Date.now();
      var kind = (opts && opts.kind === 'drawing') ? 'drawing' : 'text';
      var cooldowns = Shared.getCooldowns();
      var cd = Logic.checkCooldown(cooldowns.lastQuestionAt, now, Logic.LIMITS.QUESTION_COOLDOWN_MS);
      if (!cd.ok) return Promise.resolve({ ok: false, code: 'cooldown', remainingMs: cd.remainingMs, seconds: cd.seconds });

      var me = clientId();
      var waitingOthers = Logic.countWaitingOthers(questions, me);
      var tickets = Shared.getTickets();
      var decision = Logic.canAskQuestion(tickets, waitingOthers);
      if (!decision.ok) {
        return Promise.resolve({
          ok: false, code: 'no_ticket', waitingOthers: waitingOthers, tickets: tickets,
          message: Logic.ticketBlockedMessage(waitingOthers)
        });
      }

      var id = Shared.newId('q');
      var question = {
        id: id, text: text, kind: kind, createdAt: now, status: 'waiting',
        askedBy: me, claim: null, reply: null
      };
      return db.collection('questions').doc(id).set({
        text: text, kind: kind, createdAt: now, status: 'waiting', askedBy: me, claim: null, reply: null
      }).then(function () {
        if (decision.cost > 0) Shared.setTickets(Logic.applyAskTickets(tickets, decision.cost));
        cooldowns.lastQuestionAt = now;
        Shared.setCooldowns(cooldowns);
        // 스냅샷이 도착하기 전에도 UI 가 바로 반응하도록 로컬 캐시에 반영
        if (!questions.some(function (q) { return q.id === id; })) {
          questions = [question].concat(questions);
          notify();
        }
        return {
          ok: true, question: question, cost: decision.cost, free: decision.free,
          waitingOthers: waitingOthers, tickets: Shared.getTickets()
        };
      }).catch(function (err) { return mapCloudError(err); });
    },

    claimQuestion: function (id) {
      var me = clientId();
      var ref = db.collection('questions').doc(id);
      var alias = Shared.getAlias();
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) throw makeError('humanai/not_found', '질문을 찾을 수 없어요.');
          var q = mapDoc(doc);
          if (q.status !== 'waiting') throw makeError('humanai/not_waiting', '이미 답장이 달린 질문이에요.');
          var cs = Logic.claimState(q, me, Date.now());
          if (cs === 'other') throw makeError('humanai/claimed', '다른 알바가 먼저 집었어요. 다른 질문을 골라 주세요.');
          tx.update(ref, { claim: { by: me, alias: alias, at: Date.now() } });
          return { ok: true, question: Object.assign({}, q, { claim: { by: me, alias: alias, at: Date.now() } }) };
        });
      }).catch(function (err) {
        var mapped = mapCloudError(err);
        if (mapped.code === 'not_found' || mapped.code === 'not_waiting' || mapped.code === 'claimed') return mapped;
        return mapped;
      });
    },

    releaseClaim: function (id) {
      var me = clientId();
      var ref = db.collection('questions').doc(id);
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) return { ok: true };
          var data = doc.data() || {};
          if (data.claim && data.claim.by === me) tx.update(ref, { claim: null });
          return { ok: true };
        });
      }).catch(function (err) { return mapCloudError(err); });
    },

    answerQuestion: function (id, text, opts) {
      var now = Date.now();
      var cooldowns = Shared.getCooldowns();
      var cd = Logic.checkCooldown(cooldowns.lastReplyAt, now, Logic.LIMITS.REPLY_COOLDOWN_MS);
      if (!cd.ok) return Promise.resolve({ ok: false, code: 'cooldown', remainingMs: cd.remainingMs, seconds: cd.seconds });

      var me = clientId();
      var alias = Shared.getAlias();
      var ref = db.collection('questions').doc(id);
      var drawing = opts && opts.drawing;
      if (drawing) {
        var chk = Logic.validateDrawingReply({ imageData: drawing.data, strokes: drawing.strokes, caption: drawing.caption });
        if (!chk.ok) return Promise.resolve({ ok: false, code: chk.code, message: chk.error });
        text = chk.text;
      }
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) throw makeError('humanai/not_found', '질문을 찾을 수 없어요.');
          var q = mapDoc(doc);
          if (q.status !== 'waiting') throw makeError('humanai/not_waiting', '이미 답장이 달린 질문이에요.');
          var cs = Logic.claimState(q, me, Date.now());
          if (cs === 'other') throw makeError('humanai/claimed', '다른 알바가 답변을 쓰고 있어요.');
          var reply = { text: text, alias: alias, authorId: me, createdAt: now, votes: { fooled: 0, human: 0 } };
          if (drawing) {
            reply.drawingData = chk.imageData;
            reply.drawingCaption = chk.caption;
            reply.drawingStrokes = chk.strokesJson;
          }
          tx.update(ref, { status: 'answered', claim: null, reply: reply });
          return { ok: true, question: Object.assign({}, q, { status: 'answered', claim: null, reply: reply }) };
        });
      }).then(function (res) {
        cooldowns.lastReplyAt = now;
        Shared.setCooldowns(cooldowns);
        var reward = Logic.applyAnswerReward(Shared.getTickets());
        Shared.setTickets(reward.tickets);
        return { ok: true, question: res.question, ticketGained: reward.gained, tickets: reward.tickets };
      }).catch(function (err) { return mapCloudError(err); });
    },

    // ⏳ 3분 이상 대기한 내 질문 취소 → status:'canceled' + 질문권 1장(질문 id당 1회만) 환불
    cancelQuestion: function (id) {
      var me = clientId();
      var ref = db.collection('questions').doc(id);
      var now = Date.now();
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) throw makeError('humanai/not_found', '질문을 찾을 수 없어요.');
          var q = mapDoc(doc);
          if (q.askedBy !== me) throw makeError('humanai/not_owner', '내가 올린 질문만 취소할 수 있어요.');
          if (q.status !== 'waiting') throw makeError('humanai/not_waiting', '이미 답장이 달렸거나 취소된 질문이에요.');
          if (!Logic.isRefundableWaiting(q, now)) throw makeError('humanai/not_elapsed', '아직 3분이 지나지 않았어요.');
          tx.update(ref, { status: 'canceled', claim: null, canceledAt: now });
          return { ok: true, question: Object.assign({}, q, { status: 'canceled', claim: null, canceledAt: now }) };
        });
      }).then(function (res) {
        var refund = Shared.refundOnce(id);
        return { ok: true, question: res.question, refunded: refund.refunded, gained: refund.gained, tickets: refund.tickets };
      }).catch(function (err) {
        var mapped = mapCloudError(err);
        if (mapped.code === 'not_found' || mapped.code === 'not_owner' || mapped.code === 'not_waiting' || mapped.code === 'not_elapsed') return mapped;
        return mapped;
      });
    },

    vote: function (id, type) {
      if (type !== 'fooled' && type !== 'human') return Promise.resolve({ ok: false, code: 'bad_type' });
      var myVotes = Shared.getMyVotes();
      var prev = myVotes[id] || null;
      var dFooled = 0, dHuman = 0;
      if (prev === type) {
        if (type === 'fooled') dFooled = -1; else dHuman = -1;
        delete myVotes[id];
      } else {
        if (prev === 'fooled') dFooled = -1;
        if (prev === 'human') dHuman = -1;
        if (type === 'fooled') dFooled += 1; else dHuman += 1;
        myVotes[id] = type;
      }
      var ref = db.collection('questions').doc(id);
      var FieldValue = fb.firestore.FieldValue;
      var upd = {};
      if (dFooled) upd['reply.votes.fooled'] = FieldValue.increment(dFooled);
      if (dHuman) upd['reply.votes.human'] = FieldValue.increment(dHuman);
      if (!Object.keys(upd).length) return Promise.resolve({ ok: true, myVote: myVotes[id] || null });

      return ref.update(upd).then(function () {
        Shared.setMyVotes(myVotes);
        // 실제 투표 수치는 onSnapshot 스냅샷(로컬 쓰기 즉시 반영)으로 상태에 들어온다.
        return { ok: true, myVote: myVotes[id] || null };
      }).catch(function (err) {
        var mapped = mapCloudError(err);
        return mapped;
      });
    },

    report: function (targetType, targetId, reason) {
      return db.collection('reports').add({
        targetType: targetType, targetId: targetId, reason: reason, createdAt: Date.now()
      }).then(function () { return { ok: true }; })
        .catch(function (err) { return mapCloudError(err); });
    },

    // ── 🎁 친구 초대(referrals) — 규칙이 아직 없어 permission-denied 가 나도 앱을 망가뜨리지 않고 결과로만 돌려준다.
    submitReferral: function (inviterId) {
      var me = clientId();
      if (!Logic.isValidRefCode(inviterId) || inviterId === me) return Promise.resolve({ ok: false, code: 'self' });
      return db.collection('referrals').add({
        inviterId: inviterId, inviteeId: me, createdAt: Date.now(), claimed: false
      }).then(function () { return { ok: true }; })
        .catch(function (err) {
          var m = mapCloudError(err);
          if (m.code === 'permission') m.message = 'Firestore referrals 규칙이 아직 게시되지 않았어요.';
          return m;
        });
    },

    // 내가 초대한 사람들의 미처리 건을 찾아 claimed:true 로 바꾸고, 하루 최대 5명·총 10장 한도로 +2장씩 지급
    claimInviterReferrals: function () {
      var me = clientId();
      var now = Date.now();
      var claims = Shared.getReferralClaims(now);
      return db.collection('referrals').where('inviterId', '==', me).limit(100).get().then(function (snap) {
        var docs = [];
        snap.forEach(function (doc) { docs.push({ id: doc.id, data: doc.data() || {} }); });
        var invitedCount = docs.length;
        var unclaimed = docs.filter(function (d) { return d.data.claimed === false; });
        var reward = Logic.applyReferralRewards(Shared.getTickets(), unclaimed.length, claims.count);
        var take = unclaimed.slice(0, reward.claimedCount);
        var chain = Promise.resolve();
        take.forEach(function (d) {
          chain = chain.then(function () {
            return db.collection('referrals').doc(d.id).update({ claimed: true, claimedAt: now });
          });
        });
        return chain.then(function () {
          if (reward.claimedCount > 0) {
            Shared.setTickets(reward.tickets);
            Shared.setReferralClaims({ date: claims.date, count: reward.dailyUsed });
          }
          invitedCountCache = invitedCount;
          Shared.setInvitedCount(invitedCount);
          notify();
          return {
            ok: true, invitedCount: invitedCount, claimed: reward.claimedCount, gained: reward.gained,
            tickets: Shared.getTickets(), dailyUsed: reward.dailyUsed, skippedByDailyCap: reward.skippedByDailyCap
          };
        });
      }).catch(function (err) {
        var m = mapCloudError(err);
        if (m.code === 'permission') m.message = 'Firestore referrals 규칙이 아직 게시되지 않았어요.';
        return m;
      });
    },

    setAlias: function (name) {
      Shared.setAlias(name);
      notify();
      return Promise.resolve({ ok: true, alias: name });
    },

    // ── 🛡️ 관리자 기능 (phjnsa0412@gmail.com · 서버 규칙 isAdmin() 이 최종 판정) ──
    // 모두 결과 객체로 항상 resolve — permission-denied(규칙 미게시)도 안내 메시지로 돌려준다.
    adminGetConfig: function () {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      return Promise.resolve(db.collection(Logic.SITE_CONFIG_COLLECTION).doc(Logic.ADMIN_CONFIG_DOC).get()).then(function (snap) {
        var data = (snap && snap.exists && typeof snap.data === 'function') ? snap.data() : null;
        return { ok: true, config: Logic.normalizeAdminConfig(data) };
      }).catch(function (err) { return mapAdminError(err); });
    },

    adminSetConfig: function (doc) {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      var c = Logic.normalizeAdminConfig(doc);
      if (!c.configured) return Promise.resolve({ ok: false, code: 'invalid', message: '2차 비밀번호 설정 값이 올바르지 않아요.' });
      var me = publicUser();
      var payload = {
        salt: c.salt, passHash: c.passHash,
        updatedAt: Number(doc && doc.updatedAt) || Date.now(),
        updatedBy: String((doc && doc.updatedBy) || (me && me.email) || '')
      };
      return Promise.resolve(db.collection(Logic.SITE_CONFIG_COLLECTION).doc(Logic.ADMIN_CONFIG_DOC).set(payload)).then(function () {
        return { ok: true, config: Logic.normalizeAdminConfig(payload) };
      }).catch(function (err) { return mapAdminError(err); });
    },

    adminFetchReports: function () {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      return Promise.resolve(db.collection('reports').orderBy('createdAt', 'desc').limit(200).get()).then(function (snap) {
        var list = [];
        snap.forEach(function (doc) {
          var x = (doc.data && doc.data()) || {};
          list.push({
            id: doc.id,
            targetType: x.targetType === 'reply' ? 'reply' : 'question',
            targetId: String(x.targetId || ''),
            reason: String(x.reason || ''),
            createdAt: Number(x.createdAt) || 0
          });
        });
        return { ok: true, reports: Logic.sortReports(list) };
      }).catch(function (err) { return mapAdminError(err); });
    },

    adminDeleteReport: function (id) {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      return Promise.resolve(db.collection('reports').doc(id).delete()).then(function () {
        return { ok: true, id: id };
      }).catch(function (err) { return mapAdminError(err); });
    },

    deleteQuestion: function (id) {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      return Promise.resolve(db.collection('questions').doc(id).delete()).then(function () {
        questions = questions.filter(function (q) { return q.id !== id; });
        notify();
        return { ok: true, id: id };
      }).catch(function (err) { return mapAdminError(err); });
    },

    adminSaveSiteStatus: function (status) {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      var built = Logic.buildSiteStatus(status, Date.now());
      if (!built.ok) return Promise.resolve({ ok: false, code: built.code, message: built.error });
      var me = publicUser();
      var doc = Object.assign({}, built.status, { updatedBy: (me && me.email) || '' });
      return Promise.resolve(db.collection(Logic.SITE_CONFIG_COLLECTION).doc(Logic.SITE_STATUS_DOC).set(doc)).then(function () {
        siteStatus = Logic.normalizeSiteStatus(doc);
        siteStatusLoaded = true;
        notify();
        return { ok: true, status: siteStatus };
      }).catch(function (err) { return mapAdminError(err); });
    },

    adminFetchUsers: function () {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      return Promise.resolve(db.collection('users').limit(200).get()).then(function (snap) {
        var list = [];
        snap.forEach(function (doc) {
          var x = (doc.data && doc.data()) || {};
          list.push({
            uid: doc.id,
            alias: String(x.alias || '알바'),
            username: String(x.username || ''),
            email: String(x.email || ''),
            provider: String(x.provider || ''),
            bonusTickets: Math.max(0, Math.floor(Number(x.bonusTickets) || 0)),
            bonusNonce: String(x.bonusNonce || '')
          });
        });
        list.sort(function (a, b) { return a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0; });
        return { ok: true, users: list };
      }).catch(function (err) { return mapAdminError(err); });
    },

    // amount > 0 → bonusTickets 누적 지급 (+2 / +5) · amount <= 0 → 초기화 (bonusTickets 0 + 새 nonce)
    adminGrantBonus: function (uid, amount) {
      if (!currentUserIsAdmin()) return Promise.resolve(adminForbidden());
      if (!uid) return Promise.resolve({ ok: false, code: 'invalid', message: '사용자를 찾을 수 없어요.' });
      var add = Math.floor(Number(amount) || 0);
      var ref = db.collection('users').doc(uid);
      var nonce = Shared.newId('bn');
      var nowTs = Date.now();
      return db.runTransaction(function (tx) {
        return tx.get(ref).then(function (doc) {
          if (!doc.exists) throw makeError('humanai/not_found', '사용자를 찾을 수 없어요.');
          var cur = Math.max(0, Math.floor(Number(((doc.data && doc.data()) || {}).bonusTickets) || 0));
          var upd = add > 0 ? Logic.buildBonusGrant(cur, add, nonce, nowTs) : Logic.buildBonusReset(nonce, nowTs);
          tx.update(ref, upd);
          return { ok: true, uid: uid, bonusTickets: upd.bonusTickets, bonusNonce: nonce };
        });
      }).then(function (res) {
        // 내 계정에 지급한 경우 즉시 반영되도록 userBonus 갱신
        if (authUser && authUser.uid === uid) {
          userBonus = { bonusTickets: res.bonusTickets, bonusNonce: res.bonusNonce };
          notify();
        }
        return res;
      }).catch(function (err) {
        var mapped = mapAdminError(err);
        if (mapped.code === 'not_found') return { ok: false, code: 'not_found', message: '사용자를 찾을 수 없어요.' };
        return mapped;
      });
    },

    _teardown: function () {
      if (unsubSnap) { try { unsubSnap(); } catch (e) { /* ignore */ } unsubSnap = null; }
      if (authUnsub) { try { authUnsub(); } catch (e) { /* ignore */ } authUnsub = null; }
      if (statusUnsub) { try { statusUnsub(); } catch (e) { /* ignore */ } statusUnsub = null; }
      listeners.clear();
    }
  };

  return CloudStore;
});
