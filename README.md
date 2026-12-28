# 🧠 휴먼AI — 진짜 AI인 척하는 사람들의 질문함

> 질문을 올리면 대기실의 사람(알바)이 **AI인 척** 답장해 주는, 재미로 즐기는 패러디 PWA.
> 설치·가입·결제 없이 정적 파일만으로 돌아가고, Firebase 무료 **Spark** 플랜만 붙이면 전 세계 사용자끼리 실시간으로 이어집니다.

- 라이브: <https://human-ai-kr.web.app/> (Firebase Hosting) · <https://pjs090616.github.io/human-ai/> (GitHub Pages)
- 저장소: <https://github.com/pjs090616/human-ai>
- **v1.1 추가**: 🎨 손그림 모드(12색 캔버스 · 타임랩스 재생) · ⏱️ 60초 답변 타이머 + 자동 반납 · ⏳ 3분 대기 질문 취소·질문권 환불 · 🆘 위기 키워드 감지 → `109` · `1577-0199` · `1388` 상담번호 안내

> ⚠️ **안내** — 휴먼AI는 재미로 즐기는 패러디 서비스입니다. 실제 AI가 아니며, 답장은 대기실의 사람(알바)이 직접 씁니다.
> 🔒 비밀번호·전화번호·주민번호 같은 개인정보는 입력하지 마세요. (클라이언트에서도 전화번호/이메일/주민번호 패턴을 차단합니다.)

---

## ✨ 주요 기능

| 탭 | 내용 |
|---|---|
| 💬 **질문하기** | ChatGPT/Claude 스타일 채팅 UI · **`💬 텍스트` \| `🎨 손그림 요청` 모드 전환**(질문 입력창 바로 위) · 추천 질문 칩 · `생각하는 중...` 위트 있는 상태 로테이션 · 답장 **타자기 스트리밍** · `속았다 🤖` / `사람 같다 🧑` 투표(비율 바) · `공유 복사` · `신고` · **3분 넘게 대기한 내 질문 `질문 취소 & 질문권 환불`** · **🆘 위기 키워드 감지 시 질문 전송·티켓 차감 없이 상담번호 카드(`109` · `1577-0199` · `1388`, `tel:` 링크)** |
| 🎭 **AI인 척하기** | 대기 중인 질문 목록(대기 시간 배지 · `🎨 그림 요청` 배지) · **60초 답변 타이머(≤15초 호박색 · ≤5초 빨간 펄스 · 0초 자동 반납)** · 점유(claim) 잠금(**1분 TTL**) · **🎨 손그림 캔버스 에디터**(12색 + 지우개 + 브러시 굵기 3단계 + 되돌리기 + 전체 지우기 + 한마디 ≤120자) · **AI 말투 퀵버튼 7종** · 익명 알바명 · 개인 대시보드 |
| 🏆 **피드** | 완성된 명답변 모아보기 · **손그림 답장 카드 + `▶ 타임랩스 재생`**(획을 점 순서대로 다시 그리는 오버레이) · `최신순` / `제일 속인 순` / `인기순` 정렬 · 투표·공유·신고 |
| 🛡️ **관리자** | **`phjnsa0412@gmail.com`** 계정으로 로그인했을 때만 헤더에 `🛡️ 관리자` 버튼 표시 · 2차 비밀번호 잠금(솔트+SHA-256 해시) · 신고 확인/처리 · 질문·답장 삭제 · 공지 한 줄 배너 · 점검 모드 · 질문권 지급/관리 |

### 🎟️ 질문권(티켓) 시스템

- 첫 방문 시 **질문권 2장**으로 시작합니다. (헤더 배지 `🎟️ 질문권 2`)
- 질문 1개당 **1장** 사용(🎨 손그림 요청도 동일) — 단, 대기 중인 질문(다른 사람 질문)이 **0개**면 **무료**로 질문할 수 있어요(교착 방지).
- ⏳ 내 질문이 **3분(180,000ms)** 넘게 답장 없이 대기 중이면 생각 중 말풍선 안에 **`질문 취소 & 질문권 환불`** 버튼이 나타납니다 → 취소 시 `status: 'canceled'`(대기실·피드에서 숨김) + 질문권 **+1 환불**(질문 id당 1회, `humanai:refundedQuestions` 기록으로 중복 환불 방지).
- `AI인 척하기` 탭에서 다른 사람의 질문에 **답장을 보내면 +1장 충전** (최대 10장).
- **매일 0시(KST)에 2장 미만이면 2장으로 자동 충전** (이미 2장 넘게 모았으면 그대로 유지). 기준 날짜는 `localStorage`의 `humanai:lastTicketRefillDate` (KST `YYYY-MM-DD`).
- 질문권이 0장인데 대기 중인 질문이 있으면 입력창 위에 안내 배너와 **`AI인 척하러 가기`** 버튼이 나타납니다.
- 대기 중인 질문이 없을 때 `AI인 척하기` 탭에는 **`먼저 질문 던지러 가기`** 버튼이 나타납니다.

### 🎁 친구 초대(추천) 보상

- 헤더 **`👥 친구 초대`** 버튼(또는 `🎟️ 질문권` 배지 클릭) → 내 초대 링크(`?ref=내 ID`) 복사
- 규칙: **친구 1명 초대하면 나 +2장 · 친구 +1장! (하루 최대 5명, 총 최대 10장)**
- 초대받은 친구: 링크로 처음 들어오면 **+1장** + `친구 초대로 들어왔어요! 질문권 +1 보너스 🎟️` 토스트,
  주소창의 `?ref=` 는 `history.replaceState` 로 즉시 정리(새로고침 중복 방지)
- 초대한 사람: 미처리 초대를 `claimed:true` 로 처리하며 **+2장** (KST 하루 5명·티켓 상한 10장)
- 어뷰징 방지: 자기 초대(`ref === 내 ID`) 거부 · 같은 브라우저는 초대 보너스를 **한 번만**(`humanai:redeemedRef`)
- 체험 모드: referral 이벤트를 `localStorage` 에 저장 + `BroadcastChannel`/storage 이벤트로 **다른 탭(초대자)에 즉시 +2 지급**
- 실시간(Firebase) 모드: `referrals/{id}` 문서 `{ inviterId, inviteeId, createdAt, claimed }` 생성 →
  초대자가 `where('inviterId','==',me).where('claimed','==',false)` 조회 후 `claimed:true` 처리
  (규칙 미게시 `permission-denied` 여도 앱을 망가뜨리지 않고 결과로만 처리)

### 👤 계정(로그인 · 회원가입 · Google) — 선택 사항

- **로그인하지 않아도** 질문하기 · AI인 척하기 · 피드 · 투표 · 초대 모두 사용 가능합니다.
- 헤더 **`로그인`** 버튼(로그인 후 `계정 · HA-XXXX-XXXX`) → 모달에서 **로그인 / 회원가입 / 비밀번호 찾기**
  - 회원가입: 닉네임(`alias`, 최대 12자) · 아이디(`username`, 선택) · 이메일 · 비밀번호(6자 이상)
  - 로그인: **`아이디 또는 이메일`** + 비밀번호 · **`로그인 유지`** 체크(LOCAL/SESSION persistence)
  - **`Google로 계속하기`**: Firebase `GoogleAuthProvider` + `signInWithPopup` (팝업 차단 · `auth/operation-not-allowed` ·
    `auth/unauthorized-domain` 도 조용히 한국어 안내로 처리)
- **개인 식별코드 `HA-XXXX-XXXX`**: `SHA-256('human-ai-uid-v1:' + uid)` 앞 8자 대문자 hex — DB 쓰기 없이 uid 로부터 결정적으로 계산.
  **내 계정 모달에서만** 보이고 답장·피드 등 공개 화면에는 표시되지 않습니다.
- **비밀번호 찾기**: 이메일을 넣으면 `sendPasswordResetEmail`, 식별코드를 넣으면
  `userCodeIndex/{SHA-256('human-ai-code-reset-v1:' + 대문자 코드)}` 문서를 조회해 가입 이메일로 자동 발송(이메일은 화면에 노출하지 않음)
- 로그인하면 질문 · 답장 · 투표 · 초대에 **계정 `uid`** 가 사용되고, `users/{uid}` 문서에 프로필이 저장되며
  티켓 · 일일 충전 · 초대 한도는 **계정 전용 슬롯**(`humanai:tickets:{uid}` 등)으로 분리됩니다.
- 체험 모드(오프라인 폴백)에서는 이 브라우저에만 저장되는 **간이 로컬 계정**(솔트+해시)으로 같은 UI가 동작합니다.
  Firebase Auth Email/Password · Google 사용 설정 방법은 아래 [로그인 설정] 참고.

### 🛡️ 관리자 풀세트 (`phjnsa0412@gmail.com` 전용)

- **표시 조건**: Firebase Auth 계정 이메일이 `phjnsa0412@gmail.com`(대소문자 무시)일 때만 헤더에 `🛡️ 관리자` 버튼이 나타납니다.
  실제 권한은 **Firestore 보안 규칙의 `isAdmin()`**(`request.auth.token.email == 'phjnsa0412@gmail.com'`)이 서버에서 최종 판정합니다 — 하드코딩된 비밀번호·비밀 키는 JS에 없습니다.
- **2차 비밀번호 잠금**: 관리자 화면에 처음 들어오면 2차 비밀번호(4자 이상)를 설정합니다. 저장은 `siteConfig/admin`에 **솔트(32자 hex) + SHA-256 해시**만(`passHash = SHA-256('human-ai-admin-v1:' + salt + ':' + 입력값)`) — 평문은 저장하지 않습니다.
  다음부터는 2차 비밀번호를 통과해야 패널이 열리고, `🔒 잠금` 버튼으로 다시 잠글 수 있습니다.
- **🚨 신고 확인 (`reports`)**: 신고 목록(`targetType` · `targetId` · `reason` · `createdAt`)과 대상 질문/답장 미리보기 · `🗑 문제 글 삭제`(질문 문서 삭제) · `✅ 신고 처리 완료`(신고 문서 삭제).
- **🗑 질문/답장 삭제**: 관리자 패널 · 피드 · AI인 척하기(대기실)에서 대기/답장 완료 질문을 확인 창과 함께 바로 삭제할 수 있습니다.
- **📢 공지 한 줄 배너 (`siteConfig/status.notice` · `noticeEnabled`)**: ON/OFF 스위치 + 문구(최대 200자)를 저장하면 모든 방문자의 상단에 배너가 표시됩니다.
- **🛠️ 점검 모드 (`siteConfig/status.maintenance` · `maintenanceMessage`)**: ON/OFF + 문구(기본 `점검 중입니다`, 최대 300자).
  - 켜면 **관리자가 아닌 방문자는 전체 화면 점검 오버레이**만 보게 되고, 하단의 작은 `관리자 로그인` 링크로 로그인할 수 있습니다.
  - **관리자는 그대로 이용**하며 상단에 `점검 모드 켜짐` 리본이 표시됩니다.
- **🎟️ 질문권 지급/관리 (`users/{uid}.bonusTickets` · `bonusNonce`)**: 사용자 목록(닉네임 · 이메일 · 로그인 방식)에서 `+2` / `+5` / `초기화`(기본 2장으로).
  클라이언트는 접속(또는 상태 갱신) 때 `bonusNonce` 가 바뀐 경우에만 차액만큼 질문권에 반영(최대 10장 상한)하고, 같은 nonce 는 다시 지급하지 않습니다.
- **규칙 미게시 안전**: 아직 최신 `firestore.rules` 를 게시하지 않아 `permission-denied` 가 나도 앱이 죽지 않고, 관리자 패널 안에 `⚠️ Firestore 보안 규칙을 게시해 주세요` 안내문을 보여 줍니다.
- 체험 모드(로컬 폴백)에서도 같은 관리자 화면을 로컬 데이터로 그대로 시험해 볼 수 있습니다.

### 🛡️ 안전 · 검증 (`js/logic.js`)

- 빈 입력 / 300자(질문) · 500자(답장) 초과 차단
- 한국어·영어 욕설/비하 필터
- 전화번호(`010-1234-5678`, `01012345678`), 이메일, 주민번호 패턴 차단(개인정보 유출 방지)
- 질문 10초 · 답장 3초 쿨다운, 점유 잠금 **1분(60초 = 60000ms) TTL**, 만료 시 자동 반납 + `60초가 지나 질문이 대기실로 돌아갔어요!` 토스트
- 🎨 손그림 페이로드 검증: 이미지 `data:image/(png|jpeg|webp);base64,…` **≤180,000자**(내보낼 때 webp→jpeg→작은 png 순으로 자동 압축) · 획 JSON **≤120,000자 / ≤120획 / ≤1,500점**(압축 샘플링) · 한마디 **≤120자**
- 🆘 `detectCrisisKeyword(text)`: 자살·자해·죽고 싶음·살기 싫음 등 명확한 위기 표현만 감지(배고파 죽겠다, 죽을 맛 등 일상 과장/농담은 오탐 없음). 감지 시 **질문을 전송하지 않고 티켓도 차감하지 않으며** 차분한 지원 카드 표시 — 자살예방 상담전화 **109** (`tel:109`) · 정신건강 위기상담 전화 **1577-0199** (`tel:15770199`) · 청소년전화 **1388** (`tel:1388`)
- `신고` 모달: `욕설/비하` · `개인정보 노출` · `음란/불쾌` · `도배/광고` → `reports` 컬렉션(생성 전용, 읽기 불가)

### 🔎 SEO · 공유 미리보기
- `<title>` · description · keywords · canonical · robots(index, follow)
- Open Graph(`og:*`, `og:image = icons/og-image.png` 1200×630) + Twitter `summary_large_image`
- JSON-LD `WebApplication` (무료 `price: "0"`) · `robots.txt` · `sitemap.xml` (lastmod 2026-12-28)

---

## 🚀 모드 2가지

### 1) 체험 모드 · 로컬 (안전 폴백)
`js/config.js`의 `firebaseConfig.projectId`가 비어 있거나, 실시간 연결에 실패하면(규칙 미게시 `permission-denied`, SDK/네트워크 오류) 자동으로 켜집니다.
- `localStorage`에 저장 + `BroadcastChannel`로 **같은 브라우저의 두 탭이 실시간 연동**됩니다.
- 첫 로드 시 웃긴 명답변 7개(🎨 손그림 샘플 1개 포함) + 대기 질문 3개가 시드로 들어가 있어 바로 즐길 수 있습니다.
- 헤더 배지: `체험 모드 · 로컬`
- 규칙을 아직 게시하지 않아 폴백된 경우, 상단에 안내 배너(`Firestore 보안 규칙이 아직 게시되지 않았어요 … [다시 연결]`)가 떠서 원인을 바로 알 수 있습니다.

### 2) 실시간 · LIVE (Firebase Firestore 무료 Spark 플랜) — **현재 연결됨**
`js/config.js`에 프로젝트 `human-ai-940f0` 의 `firebaseConfig`가 입력되어 있습니다.
**다만 Firestore 보안 규칙을 게시해야 실제 실시간 모드로 동작합니다.** (프로덕션 모드로 막혀 있으면 자동으로 체험 모드로 폴백됩니다.)
게시 후 [다시 연결](새로고침)하면 헤더 배지가 `실시간 · LIVE`로 바뀝니다.

#### 규칙 게시 (필수 · 1분)
1. <https://console.firebase.google.com/project/human-ai-940f0/firestore/rules> 접속 (Firebase Console → 빌드 → Firestore Database → **규칙** 탭)
2. 이 저장소의 [`firestore.rules`](firestore.rules) 내용을 **통째로 붙여넣고 [게시]**
3. 사이트 새로고침 → 헤더 배지가 `실시간 · LIVE` 인지 확인

> 🛡️ **관리자 기능을 쓰려면 최신 `firestore.rules` 를 반드시 게시하세요** (`isAdmin()` · `questions delete` · `reports read/delete` · `siteConfig` · `users bonusTickets/bonusNonce`). 게시 전에는 관리자 패널 안에 규칙 게시 안내가 표시됩니다.
> 🎨 **v1.1 규칙도 함께 게시해야 합니다**: `questions.kind(text|drawing)` · `reply.drawingData/drawingCaption/drawingStrokes` · 점유 TTL `>= 60000`(60초) · `isValidCancelUpdate()`(waiting→canceled). 게시하지 않으면 손그림 답장·60초 만료 재점유·질문 취소가 `permission-denied`로 거부됩니다.

#### 새 Firebase 프로젝트로 옮기고 싶다면
1. <https://console.firebase.google.com/> → **프로젝트 만들기** → **빌드 → Firestore Database → 데이터베이스 만들기** (위치 `asia-northeast3 (서울)` 권장, 프로덕션 모드)
2. **규칙** 탭에 [`firestore.rules`](firestore.rules) 붙여넣고 게시
3. 프로젝트 설정(⚙️) → **내 앱** → 웹 앱(</>) 추가 → `firebaseConfig` 복사
4. `js/config.js`의 `firebaseConfig`에 그대로 붙여넣기:

```js
window.HUMANAI_CONFIG = {
  firebaseConfig: {
    apiKey: "AIza...",
    authDomain: "human-ai-xxxx.firebaseapp.com",
    projectId: "human-ai-xxxx",
    storageBucket: "human-ai-xxxx.firebasestorage.app",
    messagingSenderId: "1234567890",
    appId: "1:1234567890:web:abcdef123456"
  },
  sdkVersion: "10.12.2"
};
```

6. 커밋·푸시 → GitHub Pages 자동 배포 (아래 참고).

#### 실시간(LIVE) 모드에서 실제로 하는 일 (`js/cloud.js`)
- Firebase JS SDK(compat)를 gstatic CDN에서 동적으로 로드
- `questions` 컬렉션을 `onSnapshot`(
  `orderBy('createdAt','desc').limit(100)`)으로 구독 → 새 질문·점유·답장·투표가 모든 사용자에게 즉시 반영
- `siteConfig/status` 문서를 `onSnapshot` 으로 구독 → 공지 배너 · 점검 모드가 모든 방문자에게 실시간 반영된다 (규칙 미게시·오류 시 `maintenance:false` 로 안전 폴백)
- **점유(claim)·답장(answer)** 은 `runTransaction` 으로 충돌 방지(다른 알바의 유효 잠금 2분 TTL)
- **투표** 는 `FieldValue.increment(±1)` 로 원자적 증감, 내 투표 기록은 로컬(`humanai:myVotes`)에 저장해 변경·취소 지원
- **신고** 는 `reports` 컬렉션에 create-only 쓰기(읽기 불가)
- **질문권(티켓)** 은 `localStorage`에 저장(서버 계정 없음) — 하루 2장 자동 충전은 KST 날짜(`humanai:lastTicketRefillDate`) 기준

#### 로그인(Authentication) 설정 — 선택 (켜면 계정 기능이 실제로 동작)
1. Firebase Console → **Authentication → 시작하기**
2. **Sign-in method → 이메일/비밀번호** 사용 설정 (이메일 링크 로그인 등은 꺼도 됨)
3. **Sign-in method → Google** 사용 설정 (지원 이메일 지정)
4. **Settings → 승인된 도메인**에 `pjs090616.github.io` 추가 (GitHub Pages 주소)
5. `firestore.rules` 를 다시 게시해야 `referrals` · `users` · `accountIndex` · `userCodeIndex` 규칙이 반영됩니다.

※ Email/Password 나 Google 이 꺼져 있어도(`auth/operation-not-allowed`) 앱은 깨지지 않고 한국어 안내 메시지만 보여줍니다.
※ 익명 로그인(Anonymous)은 필요 없습니다. 로그인하지 않은 사용자는 그대로 익명 ID로 이용할 수 있습니다.

---

## 📦 GitHub Pages 배포

이 프로젝트는 빌드 도구 없이 정적 파일 그대로 배포됩니다.

```bash
git clone https://github.com/pjs090616/human-ai.git
cd human-ai
# 수정 후
git add -A && git commit -m "update" && git push origin main
```

GitHub 저장소 → **Settings → Pages → Build and deployment**
- Source: `Deploy from a branch`
- Branch: `main` / `/ (root)` → Save

라이브 주소: <https://pjs090616.github.io/human-ai/>

### Firebase Hosting(`human-ai-kr.web.app`)으로 배포
`firebase.json`(`hosting.site: "human-ai-kr"`) · `.firebaserc`(`human-ai-940f0`)가 들어 있어 Cloud Shell에서 한 줄로 배포합니다:

```bash
cd human-ai && git pull && firebase deploy --only hosting:human-ai-kr --project human-ai-940f0
```

처음 받는 경우: `git clone https://github.com/pjs090616/human-ai.git && cd human-ai && firebase deploy --only hosting:human-ai-kr --project human-ai-940f0`

---

## 🗂️ 파일 구조

```
human-ai/
├── index.html          # 화면 뼈대 (헤더·탭·뷰 3개·신고 모달)
├── css/style.css       # 크리스프 화이트(라이트) 기본 + 다크 테마, 모바일(390px)~데스크톱
├── js/config.js        # Firebase 설정 템플릿 (비어 있으면 체험 모드)
├── js/logic.js         # 순수 로직: 검증·필터·쿨다운·정렬·투표·잠금·티켓·시드
├── js/store.js         # 체험 모드 저장소(localStorage + BroadcastChannel) + 공용 저장 도우미
├── js/cloud.js         # 실시간 Firebase Firestore 저장소 (onSnapshot·트랜잭션·increment)
├── js/app.js           # UI 렌더링·이벤트·타자기 스트리밍·티켓 UI
├── manifest.json       # PWA 매니페스트
├── sw.js               # 서비스워커(앱 셸 오프라인 캐시)
├── icons/              # 192/512/maskable/apple-touch/favicon
├── firestore.rules     # Firestore 보안 규칙 (그대로 붙여넣기 · isAdmin() 포함)
├── googleffa4f401df0f90cb.html # Google Search Console 소유 확인 파일 (human-ai-kr.web.app)
├── tests/              # logic_test.js · cloud_test.js · e2e_test.py · screenshots/
└── README.md
```

## 🧪 테스트

```bash
NODE=/workspace/.cache/nodejs/bin/node
$NODE --check js/logic.js && $NODE --check js/store.js && $NODE --check js/cloud.js && $NODE --check js/app.js
$NODE tests/logic_test.js          # 로직 단위 테스트 (검증·필터·정렬·투표·잠금·티켓·일일 충전)
$NODE tests/cloud_test.js          # 가짜 Firestore SDK로 cloud.js 실시간 로직 검증
python3 tests/e2e_test.py          # Playwright E2E (데스크톱 1280x800 + 모바일 390x844)
```

---

## 📜 데이터 모델 (Firestore)

`questions/{id}`
```js
{
  text: "질문 내용",            // string, 1~300
  kind: "text" | "drawing",    // 🎨 손그림 요청(없으면 text 로 호환)
  createdAt: 1766880000000,     // number(epoch ms)
  status: "waiting" | "answered" | "canceled",
  askedBy: "human-...",         // 익명 클라이언트 ID
  claim: null | { by, alias, at }, // 답장 점유 잠금 (60초 TTL)
  canceledAt: 1766880000000,     // 취소된 경우에만
  reply: null | {
    text, alias, authorId, createdAt, votes: { fooled, human },
    // 🎨 손그림 답장일 때만 (kind: drawing 질문에만 허용)
    drawingData: "data:image/webp;base64,...",   // ≤180,000자
    drawingCaption: "짧은 한마디",                // ≤120자
    drawingStrokes: "[{c,s,p:[...]},...]"          // ≤120,000자 · ≤120획 · ≤1,500점
  }
}
```

`reports/{id}` (생성 전용 · 읽기/삭제는 관리자만)
```js
{ targetType: "question" | "reply", targetId, reason, createdAt }
```

`siteConfig/status` (공지 배너 · 점검 모드 — 누구나 읽기 · 쓰기는 관리자만)
```js
{
  maintenance: false,               // 점검 모드 ON/OFF
  maintenanceMessage: "점검 중입니다", // 점검 안내 문구 (<=300)
  notice: "",                       // 공지 한 줄 배너 문구 (<=200)
  noticeEnabled: false,             // 공지 배너 ON/OFF
  updatedAt: 1766880000000,
  updatedBy: "phjnsa0412@gmail.com"
}
```

`siteConfig/admin` (관리자 2차 비밀번호 — 관리자만 읽기/쓰기 · 평문 없음)
```js
{ salt: "<32자 hex>", passHash: "<SHA-256 64자 hex>", updatedAt: 1766880000000, updatedBy: "phjnsa0412@gmail.com" }
```

`users/{uid}` 의 관리자 보너스 필드 (관리자만 쓰기 가능)
```js
{ bonusTickets: 0, bonusNonce: "bn-...", bonusUpdatedAt: 1766880000000 }   // bonusTickets 0 + 새 nonce = 초기화(기본 2장)
```

`referrals/{id}` (친구 초대 — 생성 · claimed 처리만 가능)
```js
{ inviterId, inviteeId, createdAt, claimed: false }   // 처리 시 { claimed: true, claimedAt }
```

`users/{uid}` · `accountIndex/{loginId}` · `userCodeIndex/{codeHash}` (로그인 프로필 · 아이디/식별코드 인덱스 — `firestore.rules` 참고)

## 📄 라이선스
개인 취미/패러디 프로젝트입니다. 자유롭게 즐겨 주세요.
