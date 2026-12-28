/*
 * 휴먼AI 설정 파일 — 실시간 Firebase Firestore 모드 (무료 Spark 플랜)
 * ------------------------------------------------------------
 * firebaseConfig.projectId / apiKey 가 채워져 있으면 → "실시간 · LIVE" 모드로 자동 동작!
 *   · 질문·점유·답장·투표가 Firestore onSnapshot 으로 모든 사용자에게 실시간 반영됩니다.
 *   · 단, Firebase Console → Firestore Database → 규칙(Rules) 탭에
 *     저장소의 firestore.rules 내용을 반드시 붙여넣고 [게시] 해야 합니다.
 *     (프로덕션 모드로 막혀 있으면 앱이 permission-denied 를 감지해
 *      체험 모드(로컬)로 안전하게 자동 전환하고 안내 배너를 띄웁니다.)
 *
 * firebaseConfig 를 비우면(projectId: "") 언제든 체험 모드 · 로컬로 동작합니다.
 */
window.HUMANAI_CONFIG = {
  firebaseConfig: {
    apiKey: "AIzaSyAkBQuUb3VhulJNtIhRYexSM3BnSJI1nrI",
    authDomain: "human-ai-940f0.firebaseapp.com",
    projectId: "human-ai-940f0",
    storageBucket: "human-ai-940f0.firebasestorage.app",
    messagingSenderId: "128035293425",
    appId: "1:128035293425:web:7215351620568ea4080150"
  },
  // Firebase JS SDK(compat) 버전 — CDN(gstatic)에서 불러옵니다.
  sdkVersion: "10.12.2"
};
