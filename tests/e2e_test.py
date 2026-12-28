#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
휴먼AI — Playwright E2E 테스트 + 스크린샷
  · 데스크톱 1280x800 / 모바일 390x844
  · 체험 모드(localStorage + BroadcastChannel) 전체 흐름
  · 질문 → 생각 중 → 대기실 점유 → AI 말투 칩 → 답장 → 타자기 스트리밍 → 투표 → 피드 정렬
  · 신고 모달 · 개인정보/욕설 필터 · 테마 토글 · 2탭 실시간 · 질문권(티켓) 규칙 · 일일 충전
  · 서비스워커/매니페스트/정적 안전 점검
실행:
  LD_LIBRARY_PATH=/workspace/.cache/sysroot/usr/lib/x86_64-linux-gnu:/workspace/.cache/sysroot/lib/x86_64-linux-gnu \
  PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/pw-browsers python3 tests/e2e_test.py
"""
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / 'tests' / 'screenshots'
SHOTS.mkdir(parents=True, exist_ok=True)

passed = 0
failures = []
console_errors = []


def check(cond, label, extra=''):
    global passed
    if cond:
        passed += 1
        print('  ✓', label)
    else:
        failures.append(f'{label}  [{extra}]' if extra != '' else label)
        print('  ✗', label, f'[{extra}]' if extra != '' else '')


def section(t):
    print('\n■', t)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        pass


def start_server():
    handler = partial(QuietHandler, directory=str(ROOT))
    srv = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


def attach_error_logger(page, tag):
    def on_console(msg):
        if msg.type == 'error':
            console_errors.append(f'[{tag}] console.error: {msg.text}')
    def on_pageerror(err):
        console_errors.append(f'[{tag}] pageerror: {err}')
    page.on('console', on_console)
    page.on('pageerror', on_pageerror)


def boot(page, url):
    page.goto(url, wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_timeout(150)


def wait_text(page, selector, needle, timeout=6000):
    page.wait_for_function(
        '''([sel, needle]) => { const el = document.querySelector(sel); return !!el && el.textContent.includes(needle); }''',
        arg=[selector, needle], timeout=timeout)


def toast_text(page):
    return page.inner_text('#toast')


def ticket_text(page):
    return page.inner_text('#ticketBadge').strip()


DEMO_CONFIG_JS = ("window.HUMANAI_CONFIG = { firebaseConfig: { apiKey: '', authDomain: '', projectId: '', "
                  "storageBucket: '', messagingSenderId: '', appId: '' }, sdkVersion: '10.12.2' };")


def force_demo(ctx):
    """체험 모드 E2E 가 실제 Firebase 설정과 섞이지 않도록 config.js 를 빈 설정으로 응답."""
    ctx.route('**/js/config.js', lambda route: route.fulfill(status=200, content_type='application/javascript', body=DEMO_CONFIG_JS))


def shot(page, name):
    page.wait_for_timeout(420)
    page.screenshot(path=str(SHOTS / name))


def set_local(page, key, value):
    page.evaluate('''([k, v]) => { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }''', [key, value])


# ════════════════════════════════════════════════════════════════════
def test_static():
    section('정적 점검: 파일 · 매니페스트 · 아이콘 · 안전 문구 · 개인정보 하드코딩')
    required = ['index.html', 'css/style.css', 'js/config.js', 'js/logic.js', 'js/store.js', 'js/cloud.js', 'js/app.js',
                'manifest.json', 'sw.js', 'firestore.rules', 'README.md', 'robots.txt', 'sitemap.xml',
                'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
                'icons/og-image.png']
    for f in required:
        p = ROOT / f
        check(p.exists() and p.stat().st_size > 0, f'파일 존재: {f} ({p.stat().st_size if p.exists() else 0} bytes)')

    manifest = json.loads((ROOT / 'manifest.json').read_text('utf-8'))
    check(manifest.get('name', '').startswith('휴먼AI'), 'manifest name 휴먼AI')
    check(manifest.get('short_name') == '휴먼AI', 'manifest short_name 휴먼AI')
    check(manifest.get('display') == 'standalone', 'manifest display standalone')
    check(manifest.get('start_url') == './', 'manifest start_url 상대경로')
    check(len(manifest.get('icons', [])) >= 3, 'manifest 아이콘 3개 이상')
    for ic in manifest['icons']:
        check((ROOT / ic['src']).exists(), f"매니페스트 아이콘 파일 존재: {ic['src']}")

    check(manifest.get('theme_color') == '#ffffff' and manifest.get('background_color') == '#ffffff',
          'manifest theme_color/background_color #ffffff', f"{manifest.get('theme_color')}/{manifest.get('background_color')}")
    sw_src = (ROOT / 'sw.js').read_text('utf-8')
    check('humanai-shell-v6' in sw_src, 'sw.js 캐시 버전 v6')

    idx = (ROOT / 'index.html').read_text('utf-8')
    check('<html lang="ko" data-theme="light">' in idx, 'index.html 기본 data-theme="light"')
    check('<meta name="theme-color" content="#ffffff" />' in idx, 'index.html theme-color #ffffff')
    check('<span class="tab-label">AI인 척하기</span>' in idx, 'index.html 두 번째 탭 라벨 = AI인 척하기')
    check('AI인 척하러 가기' in idx, 'index.html 배너 버튼 = AI인 척하러 가기')
    check('패러디 서비스' in idx and '실제 AI가 아니' in idx, '푸터에 패러디·실제 AI 아님 고지')
    check('비밀번호·전화번호' in idx and '개인정보는 입력하지 마세요' in idx or '개인정보는 절대 입력하지 마세요' in idx,
          '개인정보 입력 금지 안내 문구')
    check('pjs.852412' not in idx, 'index.html 에 개인 이메일 없음')

    # 개인 이메일/비밀값 하드코딩 여부 (배포 대상 파일 전체) — 관리자 이메일(phjnsa0412@gmail.com)은 UI 판별용으로 허용
    email_hits = []
    for p in ROOT.rglob('*'):
        if not p.is_file() or '.git' in p.parts or 'tests' in p.parts or 'screenshots' in p.parts:
            continue
        if p.suffix in ('.png', '.jpg', '.zip'):
            continue
        text = p.read_text('utf-8', errors='ignore')
        text_wo_admin = re.sub(r'(?i)phjnsa0412@gmail\.com', '', text)
        if 'pjs.852412' in text or re.search(r'[A-Za-z0-9._%+-]+@gmail\.com', text_wo_admin):
            email_hits.append(str(p.relative_to(ROOT)))
    check(len(email_hits) == 0, '배포 파일에 개인 이메일 하드코딩 없음(관리자 이메일만 허용)', ', '.join(email_hits))
    check('phjnsa0412@gmail.com' in (ROOT / 'js' / 'logic.js').read_text('utf-8'), 'logic.js 에 관리자 이메일 상수 입력됨')

    cfg = (ROOT / 'js/config.js').read_text('utf-8')
    check('projectId: "human-ai-940f0"' in cfg, 'config.js 에 실제 Firebase projectId 입력됨')
    check('apiKey: "AIzaSyAkBQuUb3VhulJNtIhRYexSM3BnSJI1nrI"' in cfg, 'config.js 에 사용자 제공 apiKey 입력됨')
    check('appId: "1:128035293425:web:7215351620568ea4080150"' in cfg, 'config.js appId 일치')
    check('storageBucket: "human-ai-940f0.firebasestorage.app"' in cfg, 'config.js storageBucket 일치')

    rules = (ROOT / 'firestore.rules').read_text('utf-8')
    check("rules_version = '2'" in rules, 'firestore.rules v2 문법')
    check('match /questions/' in rules and 'match /reports/' in rules, 'questions · reports 규칙 존재')
    check('function isAdmin()' in rules and "request.auth.token.email == 'phjnsa0412@gmail.com'" in rules, 'isAdmin() 관리자 이메일 규칙')
    q_rule = rules.split('match /questions/')[1].split('match /reports/')[0]
    check('allow delete: if isAdmin();' in q_rule, 'questions 삭제는 관리자만')
    r_rule = rules.split('match /reports/')[1].split('match /siteConfig/')[0]
    check('allow read, delete: if isAdmin();' in r_rule and 'allow create: if isValidReport' in r_rule and 'allow update: if false;' in r_rule, 'reports 읽기/삭제 관리자 · 생성 공개 · 수정 불가')
    check('match /siteConfig/{docId}' in rules and "allow read: if docId == 'status' || isAdmin();" in rules and 'allow write: if isAdmin();' in rules, 'siteConfig 읽기(status 공개 · admin 관리자) / 쓰기 관리자')
    check('bonusTickets' in rules and 'bonusNonce' in rules and 'bonusFieldsUntouched' in rules and 'isValidUserBonusDoc' in rules, 'users 관리자 질문권 보너스 필드 규칙')
    check('match /referrals/' in rules and 'isValidNewReferral' in rules and 'isValidReferralClaim' in rules, 'referrals(친구 초대) 규칙 존재')
    check('match /users/' in rules and 'isValidUserDoc' in rules, 'users 프로필 규칙 존재')
    check('match /accountIndex/' in rules, 'accountIndex(아이디 로그인) 규칙 존재')
    check('match /userCodeIndex/' in rules, 'userCodeIndex(식별코드 비밀번호 찾기) 규칙 존재')
    check('>= 60000' in rules and 'at >= 120000' not in rules and '120000' not in rules.split('validDrawingReply')[0], 'firestore.rules 점유 TTL = 60000ms (60초) · 점유/답장 구 120000 제거')
    check('validDrawingReply' in rules and 'drawingData' in rules and 'drawingCaption' in rules and 'drawingStrokes' in rules,
          'firestore.rules 손그림 답장 필드 검증 존재')
    check('isValidCancelUpdate' in rules and "resource.data.status == 'canceled'" in rules, 'firestore.rules 질문 취소(waiting→canceled) 규칙 존재')
    check("d.get('kind', 'text') in ['text', 'drawing']" in rules, 'firestore.rules 질문 kind(text|drawing) 허용')
    check('180000' in rules and '180,000' in rules, 'firestore.rules 손그림 이미지 180,000자 한도')
    idx_v11 = idx
    check('askModeSwitch' in idx_v11 and '손그림 요청' in idx_v11, 'index.html 질문 모드 전환(텍스트·손그림 요청)')
    check('timelapseModal' in idx_v11 and 'timelapseCanvas' in idx_v11, 'index.html 타임랩스 재생 모달')
    check('pjs.852412' not in idx, 'index.html 에 개인 이메일 없음 (v1.1)')

    # Google Search Console 인증 파일 (정확한 바이트 · firebase.json ignore 에 걸리지 않음)
    vf_path = ROOT / 'googleffa4f401df0f90cb.html'
    check(vf_path.exists(), 'Google 인증 파일 googleffa4f401df0f90cb.html 존재')
    if vf_path.exists():
        check(vf_path.read_bytes() in (b'google-site-verification: googleffa4f401df0f90cb.html',
                                       b'google-site-verification: googleffa4f401df0f90cb.html\n'),
              'Google 인증 파일 정확한 문장(추가 내용 없음)', repr(vf_path.read_bytes()))
    fbh = json.loads((ROOT / 'firebase.json').read_text('utf-8'))
    ign = fbh.get('hosting', {}).get('ignore', [])
    check('googleffa4f401df0f90cb.html' not in ign and '*.html' not in ign and not any('google' in pat for pat in ign),
          'Google 인증 파일은 firebase.json ignore 에서 제외되지 않음', ign)

    # SEO · 공유 미리보기 메타
    check('<title>' in idx and '사실은 사람이 답장하는 반전 AI 채팅' in idx, 'SEO title 확인')
    check('name="description"' in idx and 'name="keywords"' in idx, 'SEO description·keywords')
    check('rel="canonical" href="https://human-ai-kr.web.app/"' in idx, 'canonical URL')
    check('name="robots" content="index, follow"' in idx, 'robots meta index,follow')
    for og in ['og:type', 'og:locale', 'og:site_name', 'og:title', 'og:description', 'og:url', 'og:image']:
        check(f'property="{og}"' in idx, f'Open Graph {og}')
    check('content="ko_KR"' in idx, 'og:locale=ko_KR')
    check('name="twitter:card" content="summary_large_image"' in idx, 'Twitter summary_large_image')
    check('application/ld+json' in idx and '"@type": "WebApplication"' in idx, 'JSON-LD WebApplication')
    check('"price": "0"' in idx, 'JSON-LD free price 0')
    check('og:image" content="https://human-ai-kr.web.app/icons/og-image.png"' in idx, 'og:image 절대 URL')
    from PIL import Image as _Img
    _og = _Img.open(ROOT / 'icons' / 'og-image.png')
    check(_og.size == (1200, 630), 'og-image.png 1200x630', _og.size)
    _rob = (ROOT / 'robots.txt').read_text('utf-8')
    check('User-agent: *' in _rob and 'Allow: /' in _rob and 'Sitemap: https://human-ai-kr.web.app/sitemap.xml' in _rob, 'robots.txt 내용')
    _sm = (ROOT / 'sitemap.xml').read_text('utf-8')
    check('<loc>https://human-ai-kr.web.app/</loc>' in _sm and '<lastmod>2026-12-28</lastmod>' in _sm, 'sitemap.xml URL·lastmod')

    # 서버 응답 점검 (브라우저 흐름 테스트에서도 계속 사용)
    srv, port = start_server()
    base = f'http://127.0.0.1:{port}/'
    for path in ['', 'index.html', 'css/style.css', 'js/config.js', 'js/logic.js', 'js/store.js', 'js/cloud.js',
                 'js/app.js', 'manifest.json', 'sw.js', 'icons/icon-192.png', 'icons/og-image.png', 'robots.txt', 'sitemap.xml',
                 'googleffa4f401df0f90cb.html']:
        with urllib.request.urlopen(base + path, timeout=5) as r:
            check(r.status == 200, f'HTTP 200: /{path}')
    return srv, base


# ════════════════════════════════════════════════════════════════════
def desktop_flow(pw, base):
    section('데스크톱 1280x800 — 체험 모드 전체 흐름')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800}, device_scale_factor=1)
    force_demo(ctx)
    page = ctx.new_page()
    attach_error_logger(page, 'desktop')
    boot(page, base)

    # 헤더 · 웰컴
    check(page.get_attribute('html', 'data-theme') == 'light', '기본 테마 라이트(크리스프 화이트)')
    bg = page.evaluate('getComputedStyle(document.body).backgroundColor')
    check(bg == 'rgb(255, 255, 255)', '기본 배경 #ffffff(화이트)', bg)
    check(page.get_attribute('meta[name="theme-color"]', 'content') == '#ffffff', 'theme-color 메타 #ffffff', page.get_attribute('meta[name="theme-color"]', 'content'))
    check(page.inner_text('.tab[data-view="answer"] .tab-label').strip() == 'AI인 척하기', '탭 라벨 = AI인 척하기', page.inner_text('.tab[data-view="answer"] .tab-label').strip())
    check(page.inner_text('#modeBadge').strip() == '체험 모드 · 로컬', '헤더 모드 배지: 체험 모드 · 로컬')
    check(ticket_text(page) == '🎟️ 질문권 2', '초기 질문권 배지 2장', ticket_text(page))
    check(page.is_visible('#chatWelcome'), '웰컴 화면 표시')
    chips = page.locator('.prompt-chip')
    check(chips.count() >= 6, '추천 질문 칩 6개 이상', chips.count())
    chip_texts = [chips.nth(i).inner_text() for i in range(chips.count())]
    check('오늘 저녁 메뉴 추천해줘' in chip_texts and '이치카 매력을 3줄로 설명해줘' in chip_texts, '추천 질문 칩 내용 포함')
    shot(page, 'desktop_01_chat_welcome.png')

    # ── 필터(빈 입력 · PII · 욕설)
    page.click('#sendQuestion')
    page.wait_for_timeout(150)
    check('질문을 입력해 주세요' in page.inner_text('#questionError'), '빈 질문 제출 차단')
    check(page.locator('.msg-user').count() == 0, '빈 질문은 채팅에 추가되지 않음')

    page.fill('#questionInput', '내 번호 010-1234-5678 로 연락해')
    page.click('#sendQuestion')
    page.wait_for_timeout(200)
    err = page.inner_text('#questionError')
    check('개인정보' in err, '전화번호 PII 차단 문구', err)
    check(page.locator('.msg-user').count() == 0, 'PII 질문은 추가되지 않음')

    page.fill('#questionInput', '시발 진짜')
    page.click('#sendQuestion')
    page.wait_for_timeout(200)
    err = page.inner_text('#questionError')
    check('욕설' in err, '욕설 차단 문구', err)
    check(page.locator('.msg-user').count() == 0, '욕설 질문은 추가되지 않음')

    # ── 정상 질문 제출 → 생각하는 중
    page.fill('#questionInput', '오늘 저녁 메뉴 추천해줘')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check('오늘 저녁 메뉴 추천해줘' in page.inner_text('.msg-user .bubble-user'), '질문 말풍선 추가')
    page.wait_for_selector('.msg-ai .thinking', timeout=5000)
    check('생각하는 중' in page.inner_text('.msg-ai .thinking'), '생각하는 중... 표시')
    status1 = page.inner_text('.thinking-status')
    check(len(status1) > 0 and status1.endswith('...'), '위트 있는 생각 중 상태 문구 표시', status1)
    check(page.is_hidden('#chatWelcome'), '질문 후 웰컴 화면 숨김')
    check(ticket_text(page) == '🎟️ 질문권 1', '질문 1개 제출 → 질문권 2→1', ticket_text(page))
    check(('1' in page.inner_text('#questionCount') or '/300' in page.inner_text('#questionCount')), '글자 수 카운터 표시')
    check(page.inner_text('#sendQuestion').strip() == '질문 보내기', '전송 버튼 라벨')
    # 쿨다운 표시
    page.wait_for_timeout(600)
    check('초 후 다시 질문' in page.inner_text('#cooldownMsg'), '질문 쿨다운 안내 표시', page.inner_text('#cooldownMsg'))
    shot(page, 'desktop_02_chat_thinking.png')

    # 생각 중 문구 로테이션 확인 (약 2.4초마다 다음 문구로)
    try:
        page.wait_for_function("(s1) => { const e = document.querySelector('[data-thinking] .thinking-status'); return e && e.textContent && e.textContent !== s1; }", arg=status1, timeout=7000)
    except Exception:
        pass
    status2 = page.inner_text('.thinking-status')
    check(status2 != status1, '생각 중 상태 문구 로테이션', f'{status1} → {status2}')

    # ── 답장하기 탭
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=5000)
    check(page.is_visible('#view-answer'), '답장하기 뷰 활성')
    check(page.locator('.wait-card').count() == 4, '대기 질문 카드 4개(시드 3 + 내 질문 1)', page.locator('.wait-card').count())
    check(page.inner_text('#statAnswered') == '0', '대시보드: 내가 답한 질문 0')
    check(page.inner_text('#statFooled') == '0', '대시보드: 속인 횟수 0')
    check(page.inner_text('#statSync') == '0%', '대시보드: AI 싱크로율 0%')
    check('알바 #' in page.inner_text('#aliasLabel') or '알바 #' in page.inner_text('#aliasTag'), '자동 생성 알바명 표시')
    check('분 대기 중' in page.inner_text('.wait-badge') or '방금 전' in page.inner_text('.wait-badge'), '대기 시간 배지 표시')
    shot(page, 'desktop_03_waiting_room.png')

    # 내가 올린 질문 카드(가장 최근 = 마지막 카드) 점유 → 답장 에디터
    cards = page.locator('.wait-card')
    my_card = cards.nth(cards.count() - 1)
    check('오늘 저녁 메뉴 추천해줘' in my_card.inner_text(), '내 질문 카드 확인')
    my_qid = my_card.get_attribute('data-qid')
    my_card.locator('[data-action="claim"]').click()
    page.wait_for_selector('#replyInput', timeout=5000)
    check(page.locator('.wait-card.is-mine').count() == 1, '점유된 카드가 is-mine 상태')
    check(page.locator('.ai-chip').count() == 7, 'AI 말투 퀵버튼 7개', page.locator('.ai-chip').count())
    chip_labels = [page.locator('.ai-chip').nth(i).inner_text() for i in range(7)]
    check('좋은 질문입니다!' in chip_labels and '죄송합니다. 저는 언어 모델로서' in chip_labels and '다만 주의할 점은,' in chip_labels,
          'AI 말투 칩 문구 확인')

    # AI 말투 칩 삽입 (커서 위치)
    page.click('.ai-chip[data-phrase="좋은 질문입니다!"]')
    page.click('.ai-chip[data-phrase="결론부터 말씀드리면,"]')
    val = page.input_value('#replyInput')
    check(val.startswith('좋은 질문입니다! 결론부터 말씀드리면,'), 'AI 말투 칩이 커서/끝에 자연스럽게 삽입', val)
    page.fill('#replyInput', val + ' 오늘 저녁은 김치찌개를 추천합니다. 다만 주의할 점은, 밥을 두 공기 먹게 될 수 있습니다.')
    check(page.inner_text('#replyCount').endswith('/500'), '답장 글자 수 카운터')
    shot(page, 'desktop_04_waiting_editor.png')

    # 답장 전송 → 질문권 +1, 대시보드 반영
    page.click('#sendReply')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 +1')", timeout=5000)
    t = toast_text(page)
    check('답장 완료!' in t and '질문권 +1 충전됐어요' in t, '답장 완료 토스트: 질문권 +1 충전', t)
    check(ticket_text(page) == '🎟️ 질문권 2', '답장 보상으로 질문권 1→2', ticket_text(page))
    page.wait_for_timeout(300)
    check(page.locator('.wait-card').count() == 3, '답장한 질문은 대기 목록에서 제거')
    check(page.inner_text('#statAnswered') == '1', '대시보드: 내가 답한 질문 1')
    check(page.inner_text('#statSync') == '0%', '투표 전 AI 싱크로율 0%')
    check('내일 0시에 2장 자동 충전' in page.inner_text('#dashTicketNote'), '대시보드에 일일 충전 안내 문구')

    # ── 질문하기 탭: 타자기 스트리밍 → 답장 + 투표 UI
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .reply-text.streaming', timeout=5000)
    check(True, '답장 타자기 스트리밍(.streaming) 시작 감지')
    page.wait_for_timeout(120)
    mid = page.inner_text('.msg-ai .reply-text')
    check(len(mid) > 0, '스트리밍 중 텍스트가 조금씩 나타남', len(mid))
    page.wait_for_selector('.msg-ai.stream-finished', timeout=8000)
    final_text = page.inner_text('.msg-ai .reply-text')
    check('김치찌개를 추천합니다' in final_text, '스트리밍 완료 후 답장 전문 표시')
    check('다만 주의할 점은' in final_text, '답장 내용 일치')
    check(page.is_visible('.msg-ai .vote-row'), '스트리밍 완료 후 투표 버튼 표시')
    check('속았다 🤖' in page.inner_text('.msg-ai .vote-btn[data-type="fooled"]'), '투표 버튼 라벨: 속았다 🤖')
    check('사람 같다 🧑' in page.inner_text('.msg-ai .vote-btn[data-type="human"]'), '투표 버튼 라벨: 사람 같다 🧑')
    check('AI ·' in page.inner_text('.msg-ai .msg-time') and '알바 #' in page.inner_text('.msg-ai .msg-time'), '답장 작성자(알바명) 표시')
    shot(page, 'desktop_05_chat_answered.png')

    # 투표: 속았다 → 사람 같다 변경 → 취소 → 다시 속았다
    my_vote_sel = f'.msg-ai[data-qid="{my_qid}"] .vote-row'
    page.click(f'{my_vote_sel} .vote-btn[data-type="fooled"]')
    page.wait_for_function('''(sel) => document.querySelector(sel).textContent.includes('속은 비율 100%')''', arg=my_vote_sel, timeout=4000)
    check(page.inner_text(f'{my_vote_sel} .vote-btn[data-type="fooled"]').strip().endswith('1'), '속았다 투표 → 1표', page.inner_text(f'{my_vote_sel} .vote-btn[data-type="fooled"]'))
    check(page.locator(f'{my_vote_sel} .vote-btn[data-type="fooled"].is-mine').count() == 1, '내 투표 버튼 강조')
    page.click(f'{my_vote_sel} .vote-btn[data-type="human"]')
    page.wait_for_function('''(sel) => document.querySelector(sel).textContent.includes('속은 비율 0%')''', arg=my_vote_sel, timeout=4000)
    check(page.inner_text(f'{my_vote_sel} .vote-btn[data-type="human"]').strip().endswith('1'), '사람 같다로 변경 → human 1')
    check(page.inner_text(f'{my_vote_sel} .vote-btn[data-type="fooled"]').strip().endswith('0'), '변경 시 fooled 0')
    page.click(f'{my_vote_sel} .vote-btn[data-type="human"]')
    page.wait_for_function('''(sel) => document.querySelector(sel).textContent.includes('아직 투표가 없어요')''', arg=my_vote_sel, timeout=4000)
    check(True, '같은 투표 재클릭 → 취소(0표)')
    page.click(f'{my_vote_sel} .vote-btn[data-type="fooled"]')
    page.wait_for_function('''(sel) => document.querySelector(sel).textContent.includes('속은 비율 100%')''', arg=my_vote_sel, timeout=4000)
    check(True, '다시 속았다 투표')

    # 대시보드: 속인 횟수 1 · AI 싱크로율 100%
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#statFooled', timeout=4000)
    check(page.inner_text('#statFooled') == '1', '대시보드: 속인 횟수 1', page.inner_text('#statFooled'))
    check(page.inner_text('#statSync') == '100%', '대시보드: AI 싱크로율 100%', page.inner_text('#statSync'))
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .bubble.stream-done', timeout=4000)

    # 공유 복사
    page.click(f'.msg-ai[data-qid="{my_qid}"] [data-action="share"]')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('복사')", timeout=4000)
    check('복사' in toast_text(page), '공유 복사 토스트', toast_text(page))

    # 신고 모달
    page.click(f'.msg-ai[data-qid="{my_qid}"] [data-action="report"]')
    page.wait_for_selector('#reportModal:not([hidden])', timeout=4000)
    check(page.locator('.report-reason').count() == 4, '신고 사유 4개')
    reasons = [page.locator('.report-reason').nth(i).inner_text() for i in range(4)]
    check(reasons == ['욕설/비하', '개인정보 노출', '음란/불쾌', '도배/광고'], '신고 사유 목록 일치', reasons)
    check(page.is_disabled('#reportSubmit'), '사유 선택 전 신고 버튼 비활성')
    page.click('.report-reason[data-reason="도배/광고"]')
    check(page.locator('.report-reason.is-selected').count() == 1, '신고 사유 선택 표시')
    check(page.is_enabled('#reportSubmit'), '사유 선택 후 신고 버튼 활성')
    shot(page, 'desktop_06_report_modal.png')
    page.click('#reportSubmit')
    page.wait_for_function("document.querySelector('#reportModal').hidden === true", timeout=4000)
    page.wait_for_function("document.querySelector('#toast').textContent.includes('신고가 접수')", timeout=4000)
    check('신고가 접수되었어요' in toast_text(page), '신고 접수 토스트', toast_text(page))
    rep = page.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).reports")
    check(len(rep) == 1 and rep[0]['reason'] == '도배/광고' and rep[0]['targetId'] == my_qid, 'reports 저장 확인', rep)

    # ── 피드 · 정렬
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    check(page.locator('.feed-card').count() == 8, '피드 카드 8개(시드 7 + 내 답장 1)', page.locator('.feed-card').count())
    check(page.locator('.sort-btn').count() == 3, '정렬 버튼 3개')
    check(page.locator('.feed-card').first.get_attribute('data-qid') == my_qid, '최신순: 방금 답장한 질문이 첫 카드')

    page.click('.sort-btn[data-sort="fooled"]')
    order_fooled = page.evaluate("Array.from(document.querySelectorAll('.feed-card')).map(e => e.getAttribute('data-qid'))")
    check(order_fooled[0] == 'seed-q2' and order_fooled[1] == 'seed-q5' and order_fooled[2] == 'seed-q7' and order_fooled[3] == 'seed-q3',
          '제일 속인 순 정렬 (88 → 73 → 57 → 52표)', order_fooled)
    check(page.get_attribute('.sort-btn[data-sort="fooled"]', 'aria-pressed') == 'true', '정렬 버튼 aria-pressed 갱신')

    page.click('.sort-btn[data-sort="popular"]')
    order_pop = page.evaluate("Array.from(document.querySelectorAll('.feed-card')).map(e => e.getAttribute('data-qid'))")
    check(order_pop[0] == 'seed-q2' and order_pop[1] == 'seed-q5' and order_pop[2] == 'seed-q3',
          '인기순 정렬 (총 100 → 82 → 73표)', order_pop)

    page.click('.sort-btn[data-sort="latest"]')
    page.wait_for_timeout(250)
    shot(page, 'desktop_07_feed.png')

    # 피드에서 투표 (시드 질문 속았다 수 증가 — 내가 아직 투표하지 않은 seed-q2)
    feed_fooled = page.locator('.feed-card[data-qid="seed-q2"] .vote-btn[data-type="fooled"]')
    before = int(feed_fooled.inner_text().split()[-1])
    feed_fooled.click()
    page.wait_for_timeout(400)
    after = int(page.locator('.feed-card[data-qid="seed-q2"] .vote-btn[data-type="fooled"]').inner_text().split()[-1])
    check(after == before + 1, '피드에서 속았다 투표 → +1', f'{before} → {after}')
    check(page.locator('.feed-card[data-qid="seed-q2"] .vote-btn[data-type="fooled"].is-mine').count() == 1, '피드에서도 내 투표 강조')

    # ── 테마 토글 (다크 모드) — 기본은 크리스프 화이트(라이트)
    check(page.get_attribute('html', 'data-theme') == 'light', '기본 테마 라이트(크리스프 화이트)')
    page.click('#themeToggle')
    check(page.get_attribute('html', 'data-theme') == 'dark', '테마 토글 → 다크')
    check(page.evaluate("localStorage.getItem('humanai:theme')") == 'dark', '테마 localStorage 저장(dark)')
    check(page.get_attribute('meta[name="theme-color"]', 'content') == '#0a0c12', '다크 모드 theme-color #0a0c12')
    page.wait_for_timeout(350)
    shot(page, 'desktop_08_dark_feed.png')
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .bubble.stream-done', timeout=4000)
    page.wait_for_timeout(200)
    shot(page, 'desktop_09_dark_chat.png')
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=4000)
    page.click('#editAliasBtn')
    page.wait_for_selector('#aliasInput', timeout=4000)
    check(page.get_attribute('#aliasInput', 'maxlength') == '12', '알바명 입력 maxlength=12')
    page.fill('#aliasInput', '시발알바')  # 욕설 → 거부
    page.click('#saveAliasBtn')
    page.wait_for_timeout(200)
    check('욕설' in page.inner_text('#aliasError'), '알바명 욕설 거부 메시지', page.inner_text('#aliasError'))
    page.fill('#aliasInput', '알바 #777')
    page.click('#saveAliasBtn')
    page.wait_for_function("document.querySelector('#aliasTag').textContent === '알바 #777'", timeout=4000)
    check(True, '알바명 변경 저장 (알바 #777)')
    page.click('#themeToggle')
    check(page.get_attribute('html', 'data-theme') == 'light', '다시 라이트(화이트)로 복귀')
    check(page.get_attribute('meta[name="theme-color"]', 'content') == '#ffffff', '라이트 복귀 시 theme-color #ffffff')

    # ── 0장 배너: 티켓 0 + 대기 질문 있음 → 배너 표시 & 답장하러 가기
    set_local(page, 'humanai:tickets', '0')
    set_local(page, 'humanai:cooldowns', None)
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_timeout(300)
    check(ticket_text(page) == '🎟️ 질문권 0', '티켓 0장 배지', ticket_text(page))
    check(page.is_visible('#ticketBanner'), '티켓 0 · 대기 질문 있음 → 안내 배너 표시')
    banner = page.inner_text('#ticketBannerText')
    check('질문권이 다 떨어졌어요!' in banner and 'AI인 척 답장하면 +1 충전돼요' in banner, '배너 문구: 질문권 소진 안내', banner)
    check('지금 답장하면 +1 바로 충전' in banner and '내일 0시에 2장 자동 충전돼요' in banner, '배너에 즉시 충전 + 자정 자동 충전 안내', banner)
    check('AI인 척하러 가기' in page.inner_text('#goAnswerFromBanner'), '배너에 AI인 척하러 가기 버튼')
    page.fill('#questionInput', '티켓 없이 질문 시도')
    page.click('#sendQuestion')
    page.wait_for_timeout(300)
    check('티켓 없이 질문 시도' not in page.inner_text('#chatMessages'), '티켓 0장 질문 제출 차단')
    check('질문권이 다 떨어졌어요' in page.inner_text('#questionError'), '제출 시 인라인 오류 표시')
    check(page.is_visible('#ticketBanner'), '제출 차단 후에도 0장 배너 유지')
    shot(page, 'desktop_10_ticket_banner.png')
    page.click('#goAnswerFromBanner')
    page.wait_for_timeout(300)
    check(page.is_visible('#view-answer'), 'AI인 척하러 가기 → AI인 척하기 탭 전환')

    # 서비스워커 등록 확인 (http://127.0.0.1 은 보안 컨텍스트)
    page.wait_for_timeout(800)
    sw_ok = page.evaluate('''async () => { if (!('serviceWorker' in navigator)) return false; const reg = await navigator.serviceWorker.getRegistration(); return !!reg; }''')
    check(sw_ok, '서비스워커 등록됨 (PWA 오프라인 캐시)')

    ctx.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
def two_tab_flow(pw, base):
    section('2탭 실시간(BroadcastChannel) — 탭1 질문 → 탭2 답장 → 탭1 타자기 스트리밍')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    force_demo(ctx)
    tab1 = ctx.new_page()
    attach_error_logger(tab1, 'tab1')
    boot(tab1, base)

    tab2 = ctx.new_page()
    attach_error_logger(tab2, 'tab2')
    boot(tab2, base)

    qtext = '두 탭 실시간 연동 테스트 질문이에요'
    tab1.fill('#questionInput', qtext)
    tab1.click('#sendQuestion')
    tab1.wait_for_selector('.msg-ai .thinking', timeout=5000)
    check('두 탭: 탭1에서 질문 제출 → 생각 중 표시', True)
    check(ticket_text(tab1) == '🎟️ 질문권 1', '두 탭: 탭1 질문권 2→1', ticket_text(tab1))

    # 탭2: BroadcastChannel 로 새 질문이 대기실에 즉시 등장
    tab2.click('.tab[data-view="answer"]')
    tab2.wait_for_function('''(qt) => Array.from(document.querySelectorAll('.wait-card')).some(c => c.textContent.includes(qt))''', arg=qtext, timeout=5000)
    check('두 탭: 탭2 대기실에 새 질문 실시간 등장(BroadcastChannel)', True)
    card = tab2.locator('.wait-card', has_text=qtext).first
    card.locator('[data-action="claim"]').click()
    tab2.wait_for_selector('#replyInput', timeout=5000)
    tab2.fill('#replyInput', '안녕하세요, 저는 언어 모델입니다. 방금 탭 2에서 사람이 썼습니다.')
    tab2.click('#sendReply')
    tab2.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 +1')", timeout=5000)
    check('두 탭: 탭2 답장 전송 → 질문권 +1 토스트', '질문권 +1' in toast_text(tab2), toast_text(tab2))
    check(ticket_text(tab2) == '🎟️ 질문권 2', '두 탭: 탭2 질문권 1→2', ticket_text(tab2))

    # 탭1: 리로드 없이 답장이 타자기 스트리밍으로 나타남
    tab1.wait_for_selector('.msg-ai .reply-text.streaming', timeout=6000)
    check(True, '두 탭: 탭1에 답장이 실시간으로 도착 → .streaming 감지')
    tab1.wait_for_selector('.msg-ai.stream-finished', timeout=8000)
    txt = tab1.inner_text('.msg-ai .reply-text')
    check('방금 탭 2에서 사람이 썼습니다' in txt, '두 탭: 탭1 답장 전문 수신')
    check(tab1.is_visible('.msg-ai .vote-row'), '두 탭: 탭1 투표 행 표시')
    check(ticket_text(tab1) == '🎟️ 질문권 2', '두 탭: 탭1에도 질문권 2로 동기화', ticket_text(tab1))

    # 탭1에서 투표 → 탭2 상태에도 반영되는지(대기실 통계는 authorId 기준이므로 피드에서 확인)
    tab1.click('.msg-ai .vote-btn[data-type="fooled"]')
    tab1.wait_for_function('''() => { const r = document.querySelector('.msg-ai .vote-meta'); return r && r.textContent.includes('속은 비율 100%'); }''', timeout=4000)
    check(True, '두 탭: 탭1 투표 반영')
    tab2.click('.tab[data-view="feed"]')
    tab2.wait_for_selector('.feed-card', timeout=4000)
    check(tab2.locator('.feed-card').first.get_attribute('data-qid') == tab1.get_attribute('.msg-ai', 'data-qid'),
          '두 탭: 탭2 피드에 새 명답이 최신순 1번으로 동기화')
    tab2.click('.tab[data-view="answer"]')
    tab2.wait_for_selector('#statAnswered', timeout=4000)
    check(tab2.inner_text('#statAnswered') == '1' and tab2.inner_text('#statFooled') == '1' and tab2.inner_text('#statSync') == '100%',
          '두 탭: 탭2 대시보드(답한 질문 1 · 속인 횟수 1 · 싱크로율 100%)',
          f"{tab2.inner_text('#statAnswered')}/{tab2.inner_text('#statFooled')}/{tab2.inner_text('#statSync')}")

    ctx.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
def mobile_flow(pw, base):
    section('모바일 390x844 — 레이아웃 · 스크린샷 · 무료 질문 · 0장 배너')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    force_demo(ctx)
    page = ctx.new_page()
    attach_error_logger(page, 'mobile')
    boot(page, base)

    overflow = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow <= 1, '모바일: 가로 오버플로 없음', overflow)
    check(page.is_visible('.tabbar'), '모바일: 하단 탭바 표시')
    check(page.get_attribute('html', 'data-theme') == 'light', '모바일: 기본 테마 라이트(크리스프 화이트)')
    check(page.evaluate('getComputedStyle(document.body).backgroundColor') == 'rgb(255, 255, 255)', '모바일: 기본 배경 #ffffff')
    m_label = page.inner_text('.tab[data-view="answer"] .tab-label').strip()
    check(m_label == 'AI인 척하기', '모바일: 탭 라벨 = AI인 척하기', m_label)
    m_tab = page.evaluate('''() => { const t = document.querySelector('.tab[data-view="answer"]'); const l = t.querySelector('.tab-label'); const cs = getComputedStyle(l); return { lines: Math.round(l.getBoundingClientRect().height / parseFloat(cs.fontSize) * 10) / 10, over: t.scrollWidth - t.clientWidth, sw: t.getBoundingClientRect().width }; }''')
    check(m_tab['lines'] < 1.8, '모바일: AI인 척하기 라벨 줄바꿈 없음(한 줄)', m_tab)
    check(m_tab['over'] <= 1, '모바일: AI인 척하기 탭 내용 넘침 없음', m_tab)
    tabbar_pos = page.evaluate("(() => { const r = document.querySelector('.tabbar').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; })()")
    check(abs(tabbar_pos['bottom'] - tabbar_pos['h']) <= 2, '모바일: 탭바가 화면 하단에 고정', tabbar_pos)
    check(ticket_text(page) == '🎟️ 질문권 2', '모바일: 질문권 배지 2장')
    page.wait_for_timeout(200)
    shot(page, 'mobile_01_chat_welcome.png')

    # 질문 → 생각 중
    page.fill('#questionInput', '모바일에서 질문해 봅니다: 오늘 뭐 먹지?')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-ai .thinking', timeout=5000)
    check('모바일: 질문 후 생각 중 표시', True)
    check(ticket_text(page) == '🎟️ 질문권 1', '모바일: 질문권 2→1', ticket_text(page))
    page.wait_for_timeout(150)
    shot(page, 'mobile_02_chat_thinking.png')

    # 답장하기: 내 질문 점유 → 에디터
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=5000)
    overflow2 = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow2 <= 1, '모바일: 답장하기 뷰 가로 오버플로 없음', overflow2)
    cards = page.locator('.wait-card')
    my_card = cards.nth(cards.count() - 1)
    check('모바일에서 질문해 봅니다' in my_card.inner_text(), '모바일: 내 질문 카드 확인')
    my_card.locator('[data-action="claim"]').click()
    page.wait_for_selector('#replyInput', timeout=5000)
    page.click('.ai-chip[data-phrase="분석 결과,"]')
    page.fill('#replyInput', page.input_value('#replyInput') + ' 오늘은 따뜻한 국물 요리가 좋습니다. 다만 주의할 점은, 배달비입니다.')
    page.wait_for_timeout(150)
    shot(page, 'mobile_03_waiting_editor.png')
    page.click('#sendReply')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 +1')", timeout=5000)
    check('모바일: 답장 전송 → 질문권 +1', ticket_text(page) == '🎟️ 질문권 2', ticket_text(page))

    # 채팅으로 돌아가 스트리밍 → 답장+투표
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .reply-text.streaming', timeout=5000)
    check(True, '모바일: 타자기 스트리밍 표시')
    page.wait_for_selector('.msg-ai.stream-finished', timeout=8000)
    check('따뜻한 국물 요리' in page.inner_text('.msg-ai .reply-text'), '모바일: 답장 표시')
    page.click('.msg-ai .vote-btn[data-type="fooled"]')
    page.wait_for_function("document.querySelector('.msg-ai .vote-meta').textContent.includes('속은 비율 100%')", timeout=4000)
    check(True, '모바일: 속았다 투표 반영')
    page.wait_for_timeout(200)
    shot(page, 'mobile_04_chat_answered.png')

    # 피드
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    overflow3 = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow3 <= 1, '모바일: 피드 가로 오버플로 없음', overflow3)
    page.wait_for_timeout(200)
    shot(page, 'mobile_05_feed.png')

    # 다크 모드 토글 (기본은 라이트)
    page.click('#themeToggle')
    check(page.get_attribute('html', 'data-theme') == 'dark', '모바일: 다크 테마 전환')
    page.wait_for_timeout(300)
    shot(page, 'mobile_06_dark_feed.png')
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .bubble.stream-done', timeout=4000)
    page.wait_for_timeout(200)
    shot(page, 'mobile_07_dark_chat.png')
    page.click('#themeToggle')
    check(page.get_attribute('html', 'data-theme') == 'light', '모바일: 라이트(화이트) 복귀')

    # 0장 배너 (티켓 0 + 대기 질문 있음)
    set_local(page, 'humanai:tickets', '0')
    set_local(page, 'humanai:cooldowns', None)
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_timeout(300)
    check(page.is_visible('#ticketBanner'), '모바일: 0장 배너 표시')
    check('내일 0시에 2장 자동 충전돼요' in page.inner_text('#ticketBannerText'), '모바일: 배너에 자정 자동 충전 문구')
    overflow4 = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow4 <= 1, '모바일: 배너 표시 시에도 가로 오버플로 없음', overflow4)
    page.wait_for_timeout(150)
    shot(page, 'mobile_08_ticket_banner.png')
    page.click('#goAnswerFromBanner')
    page.wait_for_timeout(250)
    check(page.is_visible('#view-answer'), '모바일: 배너의 AI인 척하러 가기 → AI인 척하기 전환')
    ctx.close()

    # ── 무료 질문(대기 질문 0) + 대기실 빈 상태 버튼
    ctx2 = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    force_demo(ctx2)
    p2 = ctx2.new_page()
    attach_error_logger(p2, 'mobile-free')
    boot(p2, base)
    p2.evaluate('''() => {
      const s = JSON.parse(localStorage.getItem('humanai:demo:v1'));
      s.questions.forEach(q => { if (q.status === 'waiting') { q.status = 'answered'; q.claim = null; q.reply = { text: '이미 답장이 달린 질문입니다.', alias: '알바 #1', authorId: 'seed-x', createdAt: Date.now(), votes: { fooled: 1, human: 1 } }; } });
      localStorage.setItem('humanai:demo:v1', JSON.stringify(s));
      localStorage.setItem('humanai:tickets', '0');
      localStorage.removeItem('humanai:cooldowns');
    }''')
    p2.reload(wait_until='domcontentloaded')
    p2.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    p2.wait_for_timeout(250)
    check(ticket_text(p2) == '🎟️ 질문권 0', '무료 질문 전 질문권 0장')
    p2.fill('#questionInput', '대기 질문이 없을 때 보내는 무료 질문')
    p2.click('#sendQuestion')
    p2.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check(p2.is_visible('#freeAskNote'), '대기 질문 0일 때 무료 질문 안내 노트 표시')
    check(p2.inner_text('#freeAskNote').strip() == '지금 대기 중인 질문이 없어 무료로 보냈어요!', '무료 질문 노트 문구 일치', p2.inner_text('#freeAskNote'))
    check(ticket_text(p2) == '🎟️ 질문권 0', '무료 질문은 티켓 소모 없음(0 유지)')
    check(p2.is_hidden('#ticketBanner'), '무료 질문 후에는 0장 배너가 뜨지 않음(내 질문만 대기 중)')
    p2.wait_for_timeout(150)
    shot(p2, 'mobile_09_free_ask.png')

    # 답장하기 빈 상태 → 먼저 질문 던지러 가기
    p2.evaluate('''() => {
      const s = JSON.parse(localStorage.getItem('humanai:demo:v1'));
      s.questions.forEach(q => { if (q.status === 'waiting') { q.status = 'answered'; q.claim = null; q.reply = { text: '정리', alias: '알바 #2', authorId: 'seed-y', createdAt: Date.now(), votes: { fooled: 0, human: 0 } }; } });
      localStorage.setItem('humanai:demo:v1', JSON.stringify(s));
    }''')
    p2.reload(wait_until='domcontentloaded')
    p2.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    p2.click('.tab[data-view="answer"]')
    p2.wait_for_selector('#waitingEmpty', timeout=5000)
    check(p2.is_visible('#goChatFromEmpty') and '먼저 질문 던지러 가기' in p2.inner_text('#goChatFromEmpty'), '대기 질문 0 → 먼저 질문 던지러 가기 버튼')
    p2.click('#goChatFromEmpty')
    p2.wait_for_timeout(250)
    check(p2.is_visible('#view-chat'), '먼저 질문 던지러 가기 → 질문하기 탭 전환')
    ctx2.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════

# ════════════════════════════════════════════════════════════════════
def fallback_flow(pw, base):
    section('실시간 모드 폴백 — Firestore 규칙 미게시(permission-denied) 시 체험 모드로 안전 전환')
    browser = pw.chromium.launch()
    # 실제 config.js(진짜 firebaseConfig) 그대로 사용하고, gstatic SDK만 가짜(permission-denied)로 응답
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    ctx.route('https://www.gstatic.com/firebasejs/**', lambda route: route.fulfill(
        status=200, content_type='application/javascript',
        body=("window.firebase = { apps: [], initializeApp: function (cfg) { var self = this; var app = { options: cfg, firestore: function () { return window.__fakeDb; } }; self.apps.push(app); return app; } };"
              "window.__fakeDb = { collection: function () { return { orderBy: function () { return this; }, limit: function () { return this; }, onSnapshot: function (cb, errCb) { setTimeout(function () { var e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; errCb(e); }, 40); return function () {}; } }; } };"
              "window.firebase.firestore = function () { return window.__fakeDb; }; window.firebase.firestore.FieldValue = { increment: function (n) { return { __increment: n }; } };")
    ))
    page = ctx.new_page()
    page.on('pageerror', lambda err: console_errors.append(f'[fallback] pageerror: {err}'))
    errors_local = []
    def on_console(msg):
        if msg.type == 'error':
            errors_local.append(msg.text)
    page.on('console', on_console)
    boot(page, base)
    page.wait_for_selector('#liveNotice:not([hidden])', timeout=8000)
    check(page.inner_text('#modeBadge').strip() == '체험 모드 · 로컬', '규칙 미게시 → 체험 모드 배지로 폴백')
    notice = page.inner_text('#liveNoticeText')
    check('Firestore 보안 규칙' in notice and '다시 연결' in notice, '규칙 게시 안내 배너 표시', notice)
    check(page.is_visible('#liveRetryBtn'), '다시 연결 버튼 표시')
    check(page.is_visible('#chatWelcome'), '폴백 후에도 앱 정상 동작(웰컴 화면)')
    # 폴백 상태에서 질문·답장도 정상 동작하는지
    page.fill('#questionInput', '규칙 게시 전 폴백 질문')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-ai .thinking', timeout=5000)
    check(ticket_text(page) == '🎟️ 질문권 1', '폴백(체험 모드)에서도 질문·티켓 정상')
    check(len(errors_local) == 0, 'permission-denied 처리 중 console.error 없음', ' / '.join(errors_local[:3]))
    check(page.is_visible('#authBtn'), '폴백 상태에서도 로그인 버튼 표시(간이 계정 사용)')
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    check(page.is_visible('#googleSignInBtn'), '폴백 로그인 모달에 Google 버튼 표시')
    page.keyboard.press('Escape')
    shot(page, 'desktop_11_rules_not_published_fallback.png')
    ctx.close()

    # SDK 로드 실패(네트워크 차단) 시에도 안전 폴백
    ctx2 = browser.new_context(viewport={'width': 1280, 'height': 800})
    ctx2.route('https://www.gstatic.com/firebasejs/**', lambda route: route.abort())
    page2 = ctx2.new_page()
    errs2 = []
    page2.on('pageerror', lambda err: errs2.append(str(err)))
    boot(page2, base)
    page2.wait_for_selector('#liveNotice:not([hidden])', timeout=12000)
    check(page2.inner_text('#modeBadge').strip() == '체험 모드 · 로컬', 'SDK 로드 실패 → 체험 모드로 폴백')
    check('실시간 서버에 연결하지 못해' in page2.inner_text('#liveNoticeText'), '연결 실패 안내 배너 표시', page2.inner_text('#liveNoticeText'))
    check(page2.is_visible('#chatWelcome'), '연결 실패 폴백 후에도 앱 정상 동작')
    check(len(errs2) == 0, 'SDK 로드 실패 시 pageerror 없음', ' / '.join(errs2[:3]))
    ctx2.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
def referral_flow(pw, base):
    section('🎁 친구 초대(추천) — 링크 · 자기 초대 거부 · 2탭 실시간 +2/+1 · 중복 사용 거부')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    force_demo(ctx)
    pageA = ctx.new_page()
    attach_error_logger(pageA, 'referral-A')
    boot(pageA, base)
    check(pageA.is_visible('#inviteBtn') and '친구 초대' in pageA.inner_text('#inviteBtn'), '헤더에 친구 초대 버튼')
    check('질문권 2' in ticket_text(pageA), '초대 전 질문권 2장')

    pageA.click('#inviteBtn')
    pageA.wait_for_selector('#inviteModal:not([hidden])', timeout=4000)
    check(pageA.inner_text('#inviteRuleText').strip() == '친구 1명 초대하면 나 +2장 · 친구 +1장! (하루 최대 5명, 총 최대 10장)', '초대 규칙 문구 일치', pageA.inner_text('#inviteRuleText'))
    invite_url = pageA.input_value('#inviteLinkInput')
    my_id = pageA.evaluate('window.__HUMANAI_DEBUG__.getMyId()')
    check(invite_url == f'{base}?ref={my_id}', '내 초대 링크 = 현재 주소 + ?ref=내 ID', invite_url)
    check(pageA.inner_text('#inviteCount').strip() == '👥 초대한 친구 0명', '초대한 친구 0명 표시')
    check('질문권 2장' in pageA.inner_text('#inviteTickets'), '모달에 내 질문권 표시')
    shot(pageA, 'desktop_14_invite_modal.png')
    pageA.click('#copyInviteBtn')
    pageA.wait_for_function("document.querySelector('#toast').textContent.includes('초대 링크를 복사했어요')", timeout=4000)
    check(True, '초대 링크 복사 토스트')
    pageA.keyboard.press('Escape')
    pageA.wait_for_function("document.querySelector('#inviteModal').hidden === true", timeout=3000)
    # 티켓 배지를 눌러도 초대 모달 열림
    pageA.click('#ticketBadge')
    pageA.wait_for_selector('#inviteModal:not([hidden])', timeout=3000)
    check(True, '티켓 배지 클릭으로도 초대 모달 열림')
    pageA.keyboard.press('Escape')

    # 자기 초대 거부 + URL 정리
    pageA.goto(invite_url, wait_until='domcontentloaded')
    pageA.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    pageA.wait_for_timeout(300)
    check(pageA.evaluate('location.search') == '', '?ref= 주소창에서 즉시 정리(history.replaceState)')
    check('내 초대 링크' in toast_text(pageA), '자기 초대 거부 토스트', toast_text(pageA))
    check(ticket_text(pageA) == '🎟️ 질문권 2', '자기 초대는 보너스 없음(2장 유지)', ticket_text(pageA))
    check(pageA.evaluate("(JSON.parse(localStorage.getItem('humanai:referrals') || '[]')).length") == 0, '자기 초대는 referral 기록 없음')

    # 같은 브라우저의 새 탭 = 새 익명 사용자(친구) → 친구 +1, 초대자 +2 (BroadcastChannel + storage)
    pageB = ctx.new_page()
    attach_error_logger(pageB, 'referral-B')
    pageB.goto(invite_url, wait_until='domcontentloaded')
    pageB.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    pageB.wait_for_timeout(300)
    check(pageB.evaluate('location.search') == '', '친구 탭도 ?ref= 주소 정리')
    check('친구 초대로 들어왔어요! 질문권 +1 보너스 🎟️' in toast_text(pageB), '친구 +1 보너스 토스트', toast_text(pageB))
    friend_id = pageB.evaluate('window.__HUMANAI_DEBUG__.getMyId()')
    check(friend_id != my_id, '친구 탭은 별도 익명 사용자 ID')
    evs = pageB.evaluate("JSON.parse(localStorage.getItem('humanai:referrals') || '[]')")
    check(len(evs) == 1 and evs[0]['inviterId'] == my_id and evs[0]['inviteeId'] == friend_id, 'referral 이벤트 기록(초대자/친구 ID)', evs)

    # 초대자 탭 A: 실시간으로 +2 충전 + 토스트 (같은 브라우저 체험 모드라 티켓 슬롯은 공유 → 친구 +1, 초대자 +2 = 5장)
    pageA.wait_for_function("document.querySelector('#toast').textContent.includes('친구 초대 보상! 질문권 +2장 충전됐어요')", timeout=8000)
    check(True, '초대자 탭에 실시간 +2 충전 토스트(BroadcastChannel)')
    check(ticket_text(pageA) == '🎟️ 질문권 5', '친구 +1 · 초대자 +2 → 질문권 2 → 5장', ticket_text(pageA))
    check(ticket_text(pageB) == '🎟️ 질문권 5', '친구 탭도 같은 체험 티켓 슬롯(5장) 동기화', ticket_text(pageB))
    evs2 = pageA.evaluate("JSON.parse(localStorage.getItem('humanai:referrals') || '[]')")
    check(len(evs2) == 1 and evs2[0]['claimed'] is True and isinstance(evs2[0].get('claimedAt'), (int, float)), 'referral claimed=true 처리', evs2)
    pageA.click('#inviteBtn')
    pageA.wait_for_selector('#inviteModal:not([hidden])', timeout=3000)
    check(pageA.inner_text('#inviteCount').strip() == '👥 초대한 친구 1명', '초대한 친구 1명으로 갱신', pageA.inner_text('#inviteCount'))
    check('질문권 5장' in pageA.inner_text('#inviteTickets'), '모달 질문권 5장 표시')
    shot(pageA, 'desktop_15_invite_modal_after.png')
    pageA.keyboard.press('Escape')

    # 친구 탭 새로고침 → 중복 보너스 없음
    pageB.reload(wait_until='domcontentloaded')
    pageB.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    check(ticket_text(pageB) == '🎟️ 질문권 5', '친구 새로고침 후 중복 지급 없음(5장 유지)', ticket_text(pageB))

    # 같은 브라우저에서 다른 초대 링크 재사용(중복 사용) 거부
    pageC = ctx.new_page()
    attach_error_logger(pageC, 'referral-C')
    pageC.goto(f'{base}?ref=human-otherfriend-0001', wait_until='domcontentloaded')
    pageC.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    pageC.wait_for_timeout(300)
    check(pageC.evaluate('location.search') == '', '중복 초대 시도도 주소 정리')
    check('이미 초대 보너스를 받은 브라우저' in toast_text(pageC), '중복 초대 거부 토스트', toast_text(pageC))
    check(ticket_text(pageC) == '🎟️ 질문권 5', '중복 초대는 보너스 없음(5장 유지)')
    check(pageC.evaluate("(JSON.parse(localStorage.getItem('humanai:referrals') || '[]')).length") == 1, '중복 초대는 기록 추가 안 함')

    # 형식 오류 ref 는 조용히 무시
    pageC.goto(f'{base}?ref=x', wait_until='domcontentloaded')
    pageC.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    pageC.wait_for_timeout(250)
    check(pageC.evaluate('location.search') == '', '형식 오류 ref 도 주소 정리')
    check(ticket_text(pageC) == '🎟️ 질문권 5', '형식 오류 ref 는 보너스 없음')
    ctx.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
def auth_flow(pw, base):
    section('👤 로그인 · 회원가입 · Google 버튼 · 로그아웃 · 비밀번호 찾기 (체험 모드 간이 계정)')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    force_demo(ctx)
    page = ctx.new_page()
    attach_error_logger(page, 'auth')
    boot(page, base)
    check(page.inner_text('#authBtnLong').strip() == '로그인', '헤더 로그인 버튼 표시')
    check(page.is_hidden('#authModal'), '시작 시 로그인 모달 숨김')

    page.click('#authBtn')
    page.wait_for_selector('#authModal:not([hidden])', timeout=4000)
    check(page.inner_text('#authTitle').strip() == '👤 로그인', '로그인 모달 제목')
    check(page.locator('.auth-tab').count() == 3, '로그인/회원가입/비밀번호 찾기 탭 3개')
    check(page.get_attribute('#authLoginId', 'placeholder') == '아이디 또는 이메일', '로그인 입력 placeholder: 아이디 또는 이메일')
    check(page.is_checked('#authKeep'), '로그인 유지 체크박스 기본 체크')
    check(page.is_visible('#googleSignInBtn') and 'Google로 계속하기' in page.inner_text('#googleSignInBtn'), 'Google로 계속하기 버튼 표시')
    check(page.locator('.auth-divider').inner_text().strip() == '또는', '또는 구분선')
    shot(page, 'desktop_12_auth_login.png')

    # 로그인 검증
    page.click('#authSubmit')
    page.wait_for_timeout(150)
    check('아이디 또는 이메일을 입력해 주세요' in page.inner_text('#authError'), '로그인 빈 입력 차단')
    page.fill('#authLoginId', 'someone@example.com')
    page.fill('#authLoginPw', '123')
    page.click('#authSubmit')
    page.wait_for_timeout(150)
    check('6자 이상' in page.inner_text('#authError'), '로그인 짧은 비밀번호 차단')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_function("document.querySelector('#authError').textContent.includes('맞지 않아요')", timeout=4000)
    check('아이디 또는 비밀번호가 맞지 않아요' in page.inner_text('#authError'), '없는 계정 로그인 실패 안내')

    # 회원가입 탭
    page.click('.auth-tab[data-mode="signup"]')
    page.wait_for_selector('#authAlias', timeout=3000)
    check(page.inner_text('#authTitle').strip() == '✨ 회원가입', '회원가입 탭 제목')
    for fid in ['#authAlias', '#authUsername', '#authEmail', '#authPassword']:
        check(page.is_visible(fid), f'회원가입 필드 {fid}')
    check(page.get_attribute('#authAlias', 'maxlength') == '12', '닉네임 maxlength 12')
    page.fill('#authAlias', '알바 #402')
    page.fill('#authUsername', 'ichika_fan')
    page.fill('#authEmail', 'bad-email')
    page.fill('#authPassword', 'secret1')
    page.click('#authSubmit')
    page.wait_for_timeout(150)
    check('이메일 형식' in page.inner_text('#authError'), '잘못된 이메일 가입 차단')
    page.fill('#authEmail', 'fan@example.com')
    page.fill('#authPassword', '123')
    page.click('#authSubmit')
    page.wait_for_timeout(150)
    check('6자 이상' in page.inner_text('#authError'), '짧은 비밀번호 가입 차단')
    page.fill('#authPassword', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=4000)
    code = page.inner_text('#userCodeValue').strip()
    check(re.match(r'^HA-[0-9A-F]{4}-[0-9A-F]{4}$', code) is not None, '가입 후 개인 식별코드 HA-XXXX-XXXX 표시(내 계정에서만)', code)
    uid = page.evaluate('window.__HUMANAI_DEBUG__.getState().user.uid')
    expected_code = page.evaluate('(uid) => window.HumanAILogic.userCodeFromUid(uid)', uid)
    check(code == expected_code, '식별코드 = SHA-256(uid) 기반 결정적 값', f'{code} vs {expected_code}')
    check(page.inner_text('#authTitle').strip() == '👤 내 계정', '가입 후 내 계정 패널')
    check(page.inner_text('#authProfileAlias').strip() == '알바 #402', '계정 닉네임 표시')
    check(page.inner_text('#authProfileUsername').strip() == 'ichika_fan', '계정 아이디 표시')
    check(page.inner_text('#authProfileEmail').strip() == 'fan@example.com', '계정 이메일 표시')
    check('체험 모드 간이 계정' in page.inner_text('#authProfileProvider'), '체험 모드 간이 계정 표시')
    shot(page, 'desktop_13_auth_account.png')
    page.click('#copyUserCodeBtn')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('식별코드를 복사했어요')", timeout=4000)
    check(True, '식별코드 복사 토스트')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=3000)

    # 헤더 계정 칩
    check(page.inner_text('#authBtnLong').strip() == '계정 · ' + code, '헤더 계정 칩: 계정 · HA-XXXX-XXXX', page.inner_text('#authBtnLong'))
    check(page.inner_text('#authBtnShort').strip() == '👤 ' + code[:7], '모바일용 짧은 계정 칩', page.inner_text('#authBtnShort'))
    check('is-signed' in (page.get_attribute('#authBtn', 'class') or ''), '헤더 버튼 로그인 상태 스타일')

    # 식별코드는 공개 화면(피드·채팅·답장 카드)에 노출되지 않는다
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    feed_text = page.inner_text('#feedList')
    check(code not in feed_text and 'HA-' not in feed_text, '피드에 식별코드 미노출')
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=4000)
    check(page.inner_text('#aliasTag').strip() == '알바 #402', '로그인 닉네임이 알바명으로 사용됨')
    check(code not in page.inner_text('#view-answer'), 'AI인 척하기 화면에 식별코드 미노출')
    page.click('.tab[data-view="chat"]')
    page.wait_for_timeout(200)

    # 로그인 계정 전용 티켓 슬롯: 질문 → -1, 로그아웃 → 익명 슬롯(2장), 재로그인 → 계정 슬롯(1장)
    page.fill('#questionInput', '로그인 계정으로 보내는 질문')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check(ticket_text(page) == '🎟️ 질문권 1', '로그인 계정 슬롯 질문권 2 → 1', ticket_text(page))
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.wait_for_timeout(300)
    check(page.inner_text('#authBtnLong').strip() == '로그인', '로그아웃 후 헤더 로그인으로 복귀')
    check(ticket_text(page) == '🎟️ 질문권 2', '로그아웃 후 익명 슬롯 질문권 2장', ticket_text(page))
    check('로그아웃했어요' in toast_text(page), '로그아웃 토스트')

    # 아이디로 로그인
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.fill('#authLoginId', 'ichika_fan')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=4000)
    check(page.inner_text('#userCodeValue').strip() == code, '아이디 로그인 → 같은 계정·같은 식별코드')
    page.keyboard.press('Escape')
    page.wait_for_timeout(250)
    check(ticket_text(page) == '🎟️ 질문권 1', '재로그인 후 계정 슬롯 질문권 1장 복귀', ticket_text(page))

    # 로그아웃 후 비밀번호 찾기(이메일·식별코드) + Google 버튼 폴백(체험 모드)
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.click('#googleSignInBtn')
    page.wait_for_function("document.querySelector('#authError') && !document.querySelector('#authError').hidden", timeout=4000)
    check('Google 로그인을 사용할 수 없어요' in page.inner_text('#authError'), '체험 모드 Google 버튼 → 안내 메시지(오류 없음)', page.inner_text('#authError'))

    page.click('.auth-tab[data-mode="reset"]')
    page.wait_for_selector('#authResetId', timeout=3000)
    page.fill('#authResetId', 'fan@example.com')
    page.click('#authSubmit')
    page.wait_for_function("document.querySelector('#authMessage') && !document.querySelector('#authMessage').hidden", timeout=4000)
    check('체험 모드' in page.inner_text('#authMessage') and '재설정' in page.inner_text('#authMessage'), '이메일 비밀번호 찾기 안내', page.inner_text('#authMessage'))
    page.fill('#authResetId', code)
    page.click('#authSubmit')
    page.wait_for_function("document.querySelector('#authMessage').textContent.includes('식별코드로 계정을 찾았어요')", timeout=4000)
    check(code + '@' not in page.inner_text('#authMessage') and 'fan@example.com' not in page.inner_text('#authMessage'), '식별코드 경로 응답에 이메일 미노출')
    page.fill('#authResetId', 'HA-0000-0000')
    page.click('#authSubmit')
    page.wait_for_function("document.querySelector('#authMessage').textContent.includes('찾지 못했어요')", timeout=4000)
    check(True, '없는 식별코드 안내')
    page.fill('#authResetId', 'not-a-code')
    page.click('#authSubmit')
    page.wait_for_function("document.querySelector('#authMessage').textContent.includes('이메일 또는 식별코드')", timeout=4000)
    check(page.evaluate("document.querySelector('#authMessage').classList.contains('is-error')"), '형식 오류 재설정은 오류 스타일로 안내')
    shot(page, 'desktop_16_auth_reset.png')
    page.keyboard.press('Escape')

    ctx.close()
    browser.close()


# ══════════════════════════════════════════════════════════════════
def admin_flow(pw, base):
    section('🛡️ 관리자 풀세트 — 표시 조건 · 2차 비밀번호 해시 · 신고 처리 · 질문 삭제 · 공지 배너 · 점검 모드 · 질문권 보너스')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    force_demo(ctx)
    page = ctx.new_page()
    attach_error_logger(page, 'admin')
    dialogs = []
    def on_dialog(d):
        dialogs.append(d.message)
        d.accept()
    page.on('dialog', on_dialog)
    boot(page, base)

    # 1) 관리자 아닌 방문자 — 관리자 버튼 · 공지 · 점검 요소 모두 숨김
    check(page.locator('#adminBtn').count() == 1 and page.inner_text('#adminBtn').strip() == '🛡️ 관리자',
          '헤더 관리자 버튼 라벨 = 🛡️ 관리자')
    check(page.is_hidden('#adminBtn'), '방문자(로그아웃) → 🛡️ 관리자 버튼 숨김')
    check(page.is_hidden('#noticeBanner'), '초기 공지 배너 숨김')
    check(page.is_hidden('#maintenanceOverlay'), '초기 점검 오버레이 숨김')
    check(page.is_hidden('#maintenanceRibbon'), '초기 점검 리본 숨김')

    # 2) 방문자로 신고 2건(답장 · 질문) + 대기 질문 1개 생성
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    first_card = page.locator('.feed-card').first
    first_card.locator('[data-action="report"]').first.click()
    page.wait_for_selector('#reportModal:not([hidden])', timeout=4000)
    page.click('.report-reason[data-reason="욕설/비하"]')
    page.click('#reportSubmit')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('신고가 접수되었어요')", timeout=4000)
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('.wait-card', timeout=4000)
    wait_card = page.locator('.wait-card').first
    wait_qid = wait_card.get_attribute('data-qid')
    wait_card.locator('[data-action="report"]').first.click()
    page.wait_for_selector('#reportModal:not([hidden])', timeout=4000)
    page.click('.report-reason[data-reason="도배/광고"]')
    page.click('#reportSubmit')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('신고가 접수되었어요')", timeout=4000)
    check(page.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).reports.length") == 2, '신고 2건 접수(답장·질문)')
    page.click('.tab[data-view="chat"]')
    page.fill('#questionInput', '관리자가 대기실에서 지울 질문')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-user .bubble-user', timeout=5000)

    # 3) 일반 사용자 가입 → 관리자 버튼 여전히 숨김
    page.click('#authBtn')
    page.wait_for_selector('#authModal:not([hidden])', timeout=4000)
    page.click('.auth-tab[data-mode="signup"]')
    page.wait_for_selector('#authAlias', timeout=3000)
    page.fill('#authAlias', '친구알바')
    page.fill('#authUsername', 'friend1')
    page.fill('#authEmail', 'friend@example.com')
    page.fill('#authPassword', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=4000)
    page.keyboard.press('Escape')
    page.wait_for_timeout(250)
    check(page.is_hidden('#adminBtn'), '일반 계정(friend@example.com) → 관리자 버튼 숨김')
    friend_uid = page.evaluate('window.__HUMANAI_DEBUG__.getState().user.uid')
    check(str(friend_uid).startswith('local-'), '친구 로컬 계정 uid', str(friend_uid))
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.wait_for_timeout(200)

    # 4) 관리자 계정 가입 (phjnsa0412@gmail.com) → 헤더에 🛡️ 관리자 버튼
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.click('.auth-tab[data-mode="signup"]')
    page.wait_for_selector('#authAlias', timeout=3000)
    page.fill('#authAlias', '관리자')
    page.fill('#authUsername', 'admin1')
    page.fill('#authEmail', 'phjnsa0412@gmail.com')
    page.fill('#authPassword', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=4000)
    page.keyboard.press('Escape')
    page.wait_for_timeout(250)
    check(page.is_visible('#adminBtn'), '관리자 계정 → 헤더에 🛡️ 관리자 버튼 표시')
    admin_uid = page.evaluate('window.__HUMANAI_DEBUG__.getState().user.uid')

    # 5) 관리자 첫 진입: 2차 비밀번호 설정 (검증 → 솔트 + SHA-256 해시만 저장)
    page.click('#adminBtn')
    page.wait_for_selector('#adminModal:not([hidden])', timeout=4000)
    page.wait_for_selector('#adminPassNew', timeout=6000)
    check('2차 비밀번호 설정' in page.inner_text('#adminLock'), '첫 진입 → 2차 비밀번호 설정 화면')
    page.fill('#adminPassNew', '12')
    page.fill('#adminPassConfirm', '12')
    page.click('#adminPassSetupBtn')
    page.wait_for_function("document.querySelector('#adminPassError').textContent.includes('4자 이상')", timeout=3000)
    check(True, '2차 비밀번호 4자 미만 거부')
    page.fill('#adminPassNew', '2468')
    page.fill('#adminPassConfirm', '1357')
    page.click('#adminPassSetupBtn')
    page.wait_for_function("document.querySelector('#adminPassError').textContent.includes('서로 달라요')", timeout=3000)
    check(True, '2차 비밀번호 확인 불일치 거부')
    page.fill('#adminPassNew', '2468')
    page.fill('#adminPassConfirm', '2468')
    page.click('#adminPassSetupBtn')
    page.wait_for_selector('#adminReportList', timeout=6000)
    check(page.evaluate('window.__HUMANAI_DEBUG__.isAdminUnlocked()') is True, '설정 완료 → 관리자 패널 잠금 해제')
    adm_cfg = page.evaluate("JSON.parse(localStorage.getItem('humanai:adminConfig'))")
    check(bool(adm_cfg.get('salt')) and len(adm_cfg.get('passHash', '')) == 64, 'adminConfig = salt + 64자 SHA-256 해시', str(adm_cfg)[:90])
    check('2468' not in json.dumps(adm_cfg), 'adminConfig 에 평문 비밀번호 없음')
    check(page.evaluate("(c) => c.passHash === window.HumanAILogic.adminPassDigest('2468', c.salt)", adm_cfg), 'passHash = SHA-256(솔트 + 비밀번호) 검증')
    shot(page, 'desktop_17_admin_reports.png')

    # 6) 신고 확인 — 목록 · 미리보기 · 신고 처리 완료 · 문제 글 삭제
    cards = page.locator('.admin-report-card')
    check(cards.count() == 2, '관리자 신고 탭에 신고 2건 표시', cards.count())
    joined = '\n'.join(cards.nth(i).inner_text() for i in range(cards.count()))
    check('답장 신고' in joined and '질문 신고' in joined, '신고 종류 배지(답장·질문)')
    check('사유: 욕설/비하' in joined and '사유: 도배/광고' in joined, '신고 사유 표시')
    check('A. ' in joined and 'Q. ' in joined, '신고 대상 미리보기(Q./A.)')
    page.locator('.admin-report-card[data-target-type="reply"] [data-action="admin-resolve-report"]').click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('신고 처리 완료')", timeout=4000)
    page.wait_for_timeout(200)
    check(page.locator('.admin-report-card').count() == 1, '신고 처리 완료 → 목록 1건')
    remaining = page.locator('.admin-report-card').first
    check(remaining.get_attribute('data-qid') == wait_qid, '남은 신고는 대기 질문 신고', str(remaining.get_attribute('data-qid')))
    n_dialogs = len(dialogs)
    remaining.locator('[data-action="admin-delete-question"]').click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('질문을 삭제했어요')", timeout=4000)
    check(len(dialogs) == n_dialogs + 1 and '삭제할까요' in dialogs[-1], '문제 글 삭제 확인 창 표시', dialogs[-1] if dialogs else '')
    page.wait_for_function("!window.__HUMANAI_DEBUG__.getState().questions.some(q => q.id === '%s')" % wait_qid, timeout=4000)
    page.wait_for_timeout(250)
    check('삭제되었거나 찾을 수 없' in page.inner_text('.admin-report-card .admin-report-preview'), '원본 삭제된 신고 미리보기 안내')
    page.locator('.admin-report-card [data-action="admin-resolve-report"]').click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('신고 처리 완료')", timeout=4000)
    page.wait_for_timeout(200)
    check(page.is_visible('#adminReportsEmpty'), '신고 모두 처리 → 빈 목록 안내')

    # 7) 관리자 패널 질문/답장 삭제
    page.click('.admin-tab[data-tab="questions"]')
    page.wait_for_selector('#adminQuestionList', timeout=4000)
    qcount = page.locator('#adminQuestionList .admin-q-card').count()
    check(qcount >= 7, '관리자 질문/답장 탭에 전체 질문 표시', qcount)
    first_panel_q = page.locator('#adminQuestionList .admin-q-card').first
    del_qid = first_panel_q.get_attribute('data-qid')
    first_panel_q.locator('[data-action="admin-delete-question"]').click()
    page.wait_for_function("!window.__HUMANAI_DEBUG__.getState().questions.some(q => q.id === '%s')" % del_qid, timeout=4000)
    page.wait_for_timeout(300)
    check(page.locator('#adminQuestionList .admin-q-card').count() == qcount - 1, '관리자 패널에서 질문 삭제 → 목록 1개 감소')

    # 8) 피드 · 대기실에서 관리자 삭제 (확인 창 포함)
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    feed_count = page.locator('.feed-card').count()
    check(page.locator('.feed-card [data-action="admin-delete-question"]').count() == feed_count, '관리자에게 피드 카드마다 삭제 버튼 표시')
    del_feed_qid = page.locator('.feed-card').first.get_attribute('data-qid')
    page.locator('.feed-card [data-action="admin-delete-question"]').first.click()
    page.wait_for_function("!window.__HUMANAI_DEBUG__.getState().questions.some(q => q.id === '%s')" % del_feed_qid, timeout=4000)
    page.wait_for_timeout(250)
    check(page.locator('.feed-card').count() == feed_count - 1, '피드에서 질문 삭제 → 카드 1개 감소')
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('.wait-card', timeout=4000)
    wait_count = page.locator('.wait-card').count()
    check(page.locator('.wait-card [data-action="admin-delete-question"]').count() == wait_count, '관리자에게 대기실 카드마다 삭제 버튼 표시')
    del_wait_qid = page.locator('.wait-card').first.get_attribute('data-qid')
    page.locator('.wait-card [data-action="admin-delete-question"]').first.click()
    page.wait_for_function("!window.__HUMANAI_DEBUG__.getState().questions.some(q => q.id === '%s')" % del_wait_qid, timeout=4000)
    page.wait_for_timeout(250)
    check(page.locator('.wait-card').count() == wait_count - 1, '대기실에서 질문 삭제 → 카드 1개 감소')

    # 9) 공지 한 줄 배너 — ON/OFF 스위치 + 문구 저장 → 상단 배너
    page.click('#adminBtn')
    page.wait_for_selector('#adminContent', timeout=6000)
    check(page.evaluate('window.__HUMANAI_DEBUG__.isAdminUnlocked()') is True, '같은 세션에서 관리자 패널 잠금 유지')
    page.click('.admin-tab[data-tab="site"]')
    page.wait_for_selector('#adminNoticeInput', timeout=4000)
    check(page.inner_text('#adminNoticeSwitchLabel').strip() == '배너 꺼짐 OFF', '공지 배너 기본 OFF')
    page.fill('#adminNoticeInput', '주말 이벤트 진행 중! 새 질문 많이 올려주세요')
    page.check('#adminNoticeEnabled')
    page.wait_for_function("document.querySelector('#adminNoticeSwitchLabel').textContent.includes('배너 켜짐 ON')", timeout=3000)
    check(page.is_checked('#adminNoticeEnabled'), '공지 ON 스위치 켜짐')
    page.click('#adminSaveNoticeBtn')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('공지 배너를 켰어요')", timeout=4000)
    st_local = page.evaluate("JSON.parse(localStorage.getItem('humanai:siteStatus'))")
    check(st_local.get('noticeEnabled') is True and st_local.get('notice') == '주말 이벤트 진행 중! 새 질문 많이 올려주세요', 'siteConfig(로컬) status.notice · noticeEnabled 저장', str(st_local))
    shot(page, 'desktop_18_admin_site.png')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)
    check(page.is_visible('#noticeBanner'), '공지 ON → 상단 배너 표시')
    check(page.inner_text('#noticeBannerText').strip() == '주말 이벤트 진행 중! 새 질문 많이 올려주세요', '공지 배너 문구 표시', page.inner_text('#noticeBannerText'))

    # 10) 점검 모드 — 관리자는 리본 + 내부 유지, 방문자는 전체 화면 오버레이 + 관리자 로그인 링크
    page.click('#adminBtn')
    page.wait_for_selector('#adminContent', timeout=6000)
    page.click('.admin-tab[data-tab="site"]')
    page.wait_for_selector('#adminMaintInput', timeout=4000)
    check(page.input_value('#adminMaintInput') == '점검 중입니다', '점검 문구 기본값 "점검 중입니다"')
    page.fill('#adminMaintInput', '잠시 점검 중입니다. 곧 돌아올게요!')
    page.check('#adminMaintEnabled')
    page.wait_for_function("document.querySelector('#adminMaintSwitchLabel').textContent.includes('점검 모드 ON')", timeout=3000)
    page.click('#adminSaveMaintBtn')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('점검 모드를 켰어요')", timeout=4000)
    st_local = page.evaluate("JSON.parse(localStorage.getItem('humanai:siteStatus'))")
    check(st_local.get('maintenance') is True and st_local.get('maintenanceMessage') == '잠시 점검 중입니다. 곧 돌아올게요!', 'siteConfig(로컬) status.maintenance · 문구 저장', str(st_local))
    check(page.is_visible('#maintenanceRibbon') and '점검 모드 켜짐' in page.inner_text('#maintenanceRibbon'), '관리자 → 상단 리본 "점검 모드 켜짐" 표시')
    check(page.is_hidden('#maintenanceOverlay'), '관리자 → 점검 오버레이 없음(그대로 이용)')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)

    # 관리자 로그아웃 → 방문자 시점: 전체 화면 점검 오버레이
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.wait_for_selector('#maintenanceOverlay:not([hidden])', timeout=4000)
    check(page.is_visible('#maintenanceOverlay'), '점검 ON · 비로그인 방문자 → 전체 화면 점검 오버레이')
    check(page.inner_text('#maintenanceMessage').strip() == '잠시 점검 중입니다. 곧 돌아올게요!', '오버레이에 편집한 점검 문구 표시', page.inner_text('#maintenanceMessage'))
    check(page.is_visible('#maintenanceAdminLogin') and page.inner_text('#maintenanceAdminLogin').strip() == '관리자 로그인', '오버레이 하단 관리자 로그인 링크')
    check(page.is_hidden('#maintenanceRibbon'), '방문자에게는 관리자 리본 숨김')
    check(page.is_hidden('#adminBtn'), '로그아웃 → 관리자 버튼 숨김')
    shot(page, 'desktop_19_maintenance_overlay.png')
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_timeout(250)
    check(page.is_visible('#maintenanceOverlay'), '새로고침 후에도 점검 오버레이 유지')

    # 오버레이의 관리자 로그인 → 로그인 모달(오버레이 위) → 관리자 로그인 시 오버레이 해제 + 리본
    page.click('#maintenanceAdminLogin')
    page.wait_for_selector('#authModal:not([hidden])', timeout=4000)
    check(page.is_visible('#authLoginId'), '관리자 로그인 링크 → 로그인 모달 표시')
    page.fill('#authLoginId', 'phjnsa0412@gmail.com')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=5000)
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=3000)
    page.wait_for_timeout(300)
    check(page.is_hidden('#maintenanceOverlay'), '관리자로 로그인 → 점검 오버레이 해제(관리자는 내부 유지)')
    check(page.is_visible('#maintenanceRibbon') and '점검 모드 켜짐' in page.inner_text('#maintenanceRibbon'), '다시 로그인한 관리자 → 점검 모드 켜짐 리본')
    check(page.is_visible('#adminBtn'), '관리자 재로그인 → 관리자 버튼 표시')

    # 11) 2차 비밀번호 잠금 게이트 (로그아웃으로 잠금 초기화됨) → 틀린 값 거부 → 맞으면 해제
    page.click('#adminBtn')
    page.wait_for_selector('#adminPassInput', timeout=6000)
    check(page.evaluate('window.__HUMANAI_DEBUG__.isAdminUnlocked()') is False, '재진입 → 2차 비밀번호 잠금 상태')
    check('2차 비밀번호' in page.inner_text('#adminLock'), '2차 비밀번호 입력 화면')
    page.fill('#adminPassInput', '0000')
    page.click('#adminPassVerifyBtn')
    page.wait_for_function("document.querySelector('#adminPassError').textContent.includes('맞지 않아요')", timeout=3000)
    check(page.is_visible('#adminPassError'), '틀린 2차 비밀번호 → 오류 안내')
    page.fill('#adminPassInput', '2468')
    page.click('#adminPassVerifyBtn')
    page.wait_for_selector('#adminContent', timeout=6000)
    check(page.evaluate('window.__HUMANAI_DEBUG__.isAdminUnlocked()') is True, '올바른 2차 비밀번호 → 잠금 해제')

    # 12) 점검 OFF · 공지 OFF
    page.click('.admin-tab[data-tab="site"]')
    page.wait_for_selector('#adminMaintInput', timeout=4000)
    page.uncheck('#adminMaintEnabled')
    page.wait_for_function("document.querySelector('#adminMaintSwitchLabel').textContent.includes('점검 모드 OFF')", timeout=3000)
    page.click('#adminSaveMaintBtn')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('점검 모드를 껐어요')", timeout=4000)
    check(page.is_hidden('#maintenanceRibbon'), '점검 OFF → 관리자 리본 숨김')
    page.uncheck('#adminNoticeEnabled')
    page.wait_for_function("document.querySelector('#adminNoticeSwitchLabel').textContent.includes('배너 꺼짐 OFF')", timeout=3000)
    page.click('#adminSaveNoticeBtn')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('공지 배너를 껐어요')", timeout=4000)
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)
    check(page.is_hidden('#noticeBanner'), '공지 OFF → 상단 배너 숨김')

    # 13) 질문권 지급/관리 — 사용자 목록 · +2/+5/초기화
    page.click('#adminBtn')
    page.wait_for_selector('#adminContent', timeout=6000)
    page.click('.admin-tab[data-tab="users"]')
    page.wait_for_selector('#adminUserList', timeout=5000)
    rows = page.locator('.admin-user-row')
    check(rows.count() == 2, '사용자 목록 2명(관리자+친구)', rows.count())
    users_text = page.inner_text('#adminUserList')
    check('friend@example.com' in users_text and 'phjnsa0412@gmail.com' in users_text, '사용자 목록에 이메일 표시')
    page.locator('.admin-user-row', has_text='friend@example.com').locator('[data-action="admin-grant"][data-amount="2"]').click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 +2장을 지급했어요')", timeout=4000)
    page.wait_for_timeout(250)
    friend_row = page.locator('.admin-user-row', has_text='friend@example.com')
    check('보너스 2장' in friend_row.inner_text(), '친구 보너스 2장 표시', friend_row.inner_text())
    acc = page.evaluate("JSON.parse(localStorage.getItem('humanai:localAccounts'))")
    check(acc[friend_uid].get('bonusTickets') == 2 and bool(acc[friend_uid].get('bonusNonce')), 'localAccounts bonusTickets=2 · bonusNonce 저장', str(acc.get(friend_uid))[:120])
    # 관리자 본인 +5 → 즉시 질문권 충전 (2 → 7)
    page.locator('.admin-user-row', has_text='phjnsa0412@gmail.com').locator('[data-action="admin-grant"][data-amount="5"]').click()
    page.wait_for_function("document.querySelector('#ticketBadge').textContent.includes('질문권 7')", timeout=5000)
    check(ticket_text(page) == '🎟️ 질문권 7', '관리자 본인 +5 → 질문권 2 → 7 즉시 충전', ticket_text(page))
    shot(page, 'desktop_20_admin_users.png')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)

    # 14) 친구 계정으로 로그인 → bonusTickets 동기화(2 + 2 = 4) · 새로고침 중복 지급 없음
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.fill('#authLoginId', 'friend1')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=5000)
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    check(ticket_text(page) == '🎟️ 질문권 4', '친구 로그인 → 질문권 2 + 보너스 2 = 4', ticket_text(page))
    check(page.is_hidden('#adminBtn'), '친구 계정 → 관리자 버튼 숨김')
    check(page.evaluate("JSON.parse(localStorage.getItem('humanai:bonusApplied:%s')).amount" % friend_uid) == 2, 'bonusApplied{uid}.amount = 2 기록')
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_timeout(250)
    check(ticket_text(page) == '🎟️ 질문권 4', '친구 새로고침 → 같은 nonce 중복 지급 없음(4장 유지)', ticket_text(page))

    # 15) 관리자가 친구 초기화 → 친구 질문권 기본 2장
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.fill('#authLoginId', 'phjnsa0412@gmail.com')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=5000)
    page.keyboard.press('Escape')
    page.wait_for_timeout(250)
    page.click('#adminBtn')
    page.wait_for_selector('#adminPassInput', timeout=6000)
    page.fill('#adminPassInput', '2468')
    page.click('#adminPassVerifyBtn')
    page.wait_for_selector('#adminContent', timeout=6000)
    page.click('.admin-tab[data-tab="users"]')
    page.wait_for_selector('#adminUserList', timeout=5000)
    page.locator('.admin-user-row', has_text='friend@example.com').locator('[data-action="admin-grant"][data-amount="0"]').click()
    page.wait_for_function("document.querySelector('#toast').textContent.includes('질문권을 초기화했어요')", timeout=4000)
    page.wait_for_timeout(250)
    check('보너스 0장' in page.locator('.admin-user-row', has_text='friend@example.com').inner_text(), '초기화 후 친구 보너스 0장 표시')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#adminModal').hidden === true", timeout=3000)
    page.click('#authBtn')
    page.wait_for_selector('#authLogoutBtn', timeout=4000)
    page.click('#authLogoutBtn')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)
    page.click('#authBtn')
    page.wait_for_selector('#authLoginId', timeout=4000)
    page.fill('#authLoginId', 'friend1')
    page.fill('#authLoginPw', 'secret1')
    page.click('#authSubmit')
    page.wait_for_selector('#userCodeValue', timeout=5000)
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    check(ticket_text(page) == '🎟️ 질문권 2', '친구 초기화 동기화 → 질문권 기본 2장', ticket_text(page))

    ctx.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
# 🎨 v1.1 — 손그림 모드 · ⏱️ 60초 타이머 · ⏳ 3분 취소 환불 · 🆘 위기 안내
def v11_flow(pw, base):
    section('🎨 v1.1 — 손그림 모드(12색·캠버스·타임랩스) · ⏱️ 60초 타이머/만료 · ⏳ 3분 취소 환불 · 🆘 위기 카드')
    browser = pw.chromium.launch()

    # ── 데스크톱: 손그림 요청 → 캠버스 에디터 → 답장 → 타임랩스 → 피드 → 60초 만료
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800}, device_scale_factor=1)
    force_demo(ctx)
    page = ctx.new_page()
    attach_error_logger(page, 'v11-desktop')
    boot(page, base)

    check(page.is_visible('#askModeSwitch'), '질문 입력창 위 모드 전환 표시')
    pills = page.locator('#askModeSwitch .mode-pill')
    check(pills.count() == 2, '모드 pill 2개 (텍스트 · 손그림 요청)', pills.count())
    check('💬 텍스트' in pills.nth(0).inner_text() and '🎨 손그림 요청' in pills.nth(1).inner_text(), 'pill 라벨 확인')
    check(pills.nth(0).get_attribute('aria-pressed') == 'true' and 'is-active' in (pills.nth(0).get_attribute('class') or ''), '기본은 텍스트 모드')

    page.click('#askModeSwitch .mode-pill[data-kind="drawing"]')
    check('is-active' in (page.get_attribute('#askModeSwitch .mode-pill[data-kind="drawing"]', 'class') or ''), '손그림 요청 모드 활성')
    check(page.inner_text('#sendQuestion').strip() == '🎨 그림 요청 보내기', '손그림 모드 전송 버튼 라벨', page.inner_text('#sendQuestion'))
    check('그림' in (page.get_attribute('#questionInput', 'placeholder') or ''), '손그림 모드 placeholder 변경')
    check(page.evaluate('window.__HUMANAI_DEBUG__.getAskKind()') == 'drawing', 'askKind=drawing')

    page.fill('#questionInput', '이치카를 귀엽게 손그림으로 그려줘!')
    page.click('#sendQuestion')
    page.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check(ticket_text(page) == '🎟️ 질문권 1', '손그림 요청도 질문권 1장 차감(2→1)', ticket_text(page))
    draw_qid = page.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.slice(-1)[0].id")
    saved_q = page.evaluate("(id) => JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.find(q => q.id === id)", draw_qid)
    check(saved_q.get('kind') == 'drawing', '손그림 요청 질문 kind=drawing 저장', saved_q.get('kind'))

    # AI인 척하기: 그림 요청 배지 · 점유 → 캠버스 에디터
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=5000)
    draw_card = page.locator('.wait-card', has_text='이치카를 귀엽게 손그림으로').first
    check(draw_card.locator('.kind-badge').count() == 1 and '🎨 그림 요청' in draw_card.locator('.kind-badge').inner_text(), '손그림 요청 카드에 🎨 그림 요청 배지')
    draw_card.locator('[data-action="claim"]').click()
    page.wait_for_selector('#drawingCanvas', timeout=5000)
    check(page.locator('.drawing-editor').count() == 1, '점유 후 손그림 캠버스 에디터 표시')
    check(page.locator('.swatch[data-swatch-color]').count() == 12, '손그림 색상 12가지', page.locator('.swatch[data-swatch-color]').count())
    check(page.locator('.swatch-eraser').count() == 1, '지우개 버튼 존재')
    check(page.locator('.size-btn').count() == 3, '브러시 굵기 3단계', page.locator('.size-btn').count())
    check(page.locator('#drawUndoBtn').count() == 1 and page.locator('#drawClearBtn').count() == 1, '되돌리기 · 전체 지우기 버튼 존재')
    check(page.locator('#drawingCaption').get_attribute('maxlength') == '120', '그림 한마디 최대 120자')
    touch_action = page.evaluate("getComputedStyle(document.querySelector('#drawingCanvas')).touchAction")
    check(touch_action == 'none', '캠버스 touch-action: none (모바일 스크롤 충돌 방지)', touch_action)
    canvas_box = page.locator('#drawingCanvas').bounding_box()
    check(bool(canvas_box) and abs(canvas_box['width'] / max(1, canvas_box['height']) - 4 / 3) < 0.05, '캠버스 4:3 비율', str(canvas_box))

    # ⏱️ 60초 타이머 표시
    timer = page.locator('[data-claim-timer]')
    check(timer.count() == 1, '점유 시 60초 답변 타이머 표시')
    secs1 = int(page.inner_text('[data-claim-timer] .claim-timer-num'))
    check(55 <= secs1 <= 60, '타이머 시작 약 60초', secs1)
    check(page.get_attribute('[data-claim-timer]', 'data-level') == 'normal', '타이머 시작 단계 normal')
    page.wait_for_timeout(1800)
    secs2 = int(page.inner_text('[data-claim-timer] .claim-timer-num'))
    check(secs2 < secs1, '타이머 1초 이상 감소', f'{secs1} → {secs2}')

    def draw_line(x1, y1, x2, y2, steps=8):
        page.evaluate("document.querySelector('#drawingCanvas').scrollIntoView({block: 'center', behavior: 'instant'})")
        page.wait_for_timeout(60)
        box = page.locator('#drawingCanvas').bounding_box()
        page.mouse.move(box['x'] + box['width'] * x1, box['y'] + box['height'] * y1)
        page.mouse.down()
        for s in range(1, steps + 1):
            page.mouse.move(box['x'] + box['width'] * (x1 + (x2 - x1) * s / steps),
                            box['y'] + box['height'] * (y1 + (y2 - y1) * s / steps))
        page.mouse.up()

    page.locator('#drawingCanvas').scroll_into_view_if_needed()
    draw_line(0.25, 0.35, 0.75, 0.35)
    strokes_now = page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].strokes.length', draw_qid)
    check(strokes_now == 1, '캠버스 드래그로 획 1개 기록', strokes_now)
    pts_now = page.evaluate('(id) => { const e = window.__HUMANAI_DEBUG__.getDrawingEditors()[id]; return e && e.strokes[0] ? e.strokes[0].points.length : 0; }', draw_qid)
    check(pts_now >= 2, '획에 샘플 포인트 기록', pts_now)
    page.click('#drawUndoBtn')
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].strokes.length', draw_qid) == 0, '되돌리기(Undo) → 획 0')
    page.click('.swatch[data-color="#ef4444"]')
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].color', draw_qid) == '#ef4444', '색상 선택 → 빨강')
    page.click('.size-btn[data-size="12"]')
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].size', draw_qid) == 12, '브러시 굵기 선택 → 굵게(12)')
    page.click('.swatch-eraser')
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].eraser', draw_qid) is True, '지우개 선택')
    page.click('.swatch[data-color="#111827"]')
    page.click('.size-btn[data-size="6"]')
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].eraser', draw_qid) is False, '색상 다시 선택 → 지우개 해제')

    # 최종 그림: 냥이 얼굴 (여러 획) + 핑크 볼터치
    draw_line(0.5, 0.24, 0.7, 0.34, 6)
    draw_line(0.7, 0.34, 0.76, 0.56, 6)
    draw_line(0.76, 0.56, 0.62, 0.74, 6)
    draw_line(0.62, 0.74, 0.38, 0.74, 6)
    draw_line(0.38, 0.74, 0.24, 0.56, 6)
    draw_line(0.24, 0.56, 0.3, 0.34, 6)
    draw_line(0.3, 0.34, 0.5, 0.24, 6)
    draw_line(0.32, 0.34, 0.27, 0.14, 3)
    draw_line(0.27, 0.14, 0.4, 0.26, 3)
    draw_line(0.68, 0.34, 0.73, 0.14, 3)
    draw_line(0.73, 0.14, 0.6, 0.26, 3)
    page.click('.size-btn[data-size="12"]')
    draw_line(0.4, 0.48, 0.4, 0.5, 2)
    draw_line(0.6, 0.48, 0.6, 0.5, 2)
    page.click('.size-btn[data-size="6"]')
    draw_line(0.46, 0.58, 0.5, 0.62, 3)
    draw_line(0.5, 0.62, 0.54, 0.58, 3)
    page.click('.swatch[data-color="#ec4899"]')
    draw_line(0.3, 0.58, 0.38, 0.6, 3)
    draw_line(0.7, 0.58, 0.62, 0.6, 3)
    check(page.evaluate('(id) => window.__HUMANAI_DEBUG__.getDrawingEditors()[id].strokes.length', draw_qid) >= 15, '그림 획 여러 개 기록됨')
    page.fill('#drawingCaption', '이치카 냥이 완성 🐱')
    check('/120' in page.inner_text('#drawingCount'), '그림 한마디 글자 수 카운터', page.inner_text('#drawingCount'))
    page.wait_for_timeout(200)
    shot(page, 'desktop_21_drawing_editor.png')

    # 그림 답장 전송 → 압축 이미지 · 획 JSON · 티켓 +1
    page.click('#sendDrawingReply')
    page.wait_for_function("document.querySelector('#toast').textContent.includes('그림 답장 완료')", timeout=6000)
    check('질문권 +1' in toast_text(page), '그림 답장 완료 토스트 · 질문권 +1', toast_text(page))
    check(ticket_text(page) == '🎟️ 질문권 2', '손그림 질문(-1) + 그림 답장(+1) → 질문권 2', ticket_text(page))
    answered = page.evaluate("(id) => JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.find(q => q.id === id)", draw_qid)
    check(answered.get('status') == 'answered', '손그림 질문 상태 answered')
    rep = answered.get('reply') or {}
    img_data = rep.get('drawingData') or ''
    check(img_data.startswith('data:image/') and 0 < len(img_data) <= 180000, '손그림 이미지 data URL · 180,000자 이하', f'{img_data[:24]}… {len(img_data)}자')
    strokes_json = rep.get('drawingStrokes') or ''
    stroke_info = page.evaluate('''(s) => { const a = HumanAILogic.parseStrokes(s); return { n: a.length, pts: HumanAILogic.countStrokePoints(a), len: s.length }; }''', strokes_json)
    check(1 <= stroke_info['n'] <= 120 and 1 <= stroke_info['pts'] <= 1500, '타임랩스 획 데이터 ≤120획/≤1,500점', str(stroke_info))
    check(stroke_info['len'] <= 120000, '타임랩스 획 JSON ≤120,000자', stroke_info['len'])
    check(rep.get('drawingCaption') == '이치카 냥이 완성 🐱', '그림 한마디 저장', rep.get('drawingCaption'))
    check(rep.get('text') == '이치카 냥이 완성 🐱', '답장 text = 캡션')

    # 채팅: 손그림 답장 + ▶ 타임랩스 재생
    page.click('.tab[data-view="chat"]')
    page.wait_for_selector('.msg-ai .bubble-drawing img.drawing-img', timeout=5000)
    check(page.is_visible('.msg-ai .bubble-drawing img.drawing-img'), '채팅에 손그림 답장 이미지 표시')
    check('이치카 냥이 완성' in page.inner_text('.msg-ai .drawing-caption'), '채팅에 그림 한마디 표시')
    tl_btn = page.locator('.msg-ai .timelapse-btn')
    check(tl_btn.count() == 1 and '▶ 타임랩스 재생' in tl_btn.inner_text(), '채팅에 ▶ 타임랩스 재생 버튼')
    img_loaded = page.evaluate("(() => { const i = document.querySelector('.msg-ai .bubble-drawing img.drawing-img'); return !!(i && i.complete && i.naturalWidth > 0); })()")
    check(bool(img_loaded), '손그림 답장 이미지 실제 로드됨')
    tl_btn.click()
    page.wait_for_selector('#timelapseModal:not([hidden])', timeout=4000)
    check(page.is_visible('#timelapseCanvas'), '타임랩스 캠버스 오버레이 열림')
    check('이치카 냥이 완성' in page.inner_text('#timelapseCaption'), '타임랩스 캡션 표시')
    page.wait_for_function("document.querySelector('#timelapseProgress').textContent === '100%'", timeout=9000)
    check(True, '타임랩스 재생 완료(100%)')
    tl_pixels = page.evaluate("(() => { const c = document.querySelector('#timelapseCanvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) n++; } return n; })()")
    check(tl_pixels > 500, '타임랩스 캠버스에 그림이 실제로 그려짐(비-흰 픽셀)', tl_pixels)
    shot(page, 'desktop_22_timelapse.png')
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#timelapseModal').hidden === true", timeout=3000)
    check(True, 'ESC → 타임랩스 모달 닫힘')

    # 피드: 내 손그림 카드 + 시드 손그림 샘플
    page.click('.tab[data-view="feed"]')
    page.wait_for_selector('.feed-card', timeout=4000)
    my_feed = page.locator(f'.feed-card[data-qid="{draw_qid}"]')
    check(my_feed.locator('img.drawing-img').count() == 1, '피드 손그림 답장 카드 이미지')
    check(my_feed.locator('.timelapse-btn').count() == 1, '피드 손그림 카드에 타임랩스 버튼')
    seed_draw = page.locator('.feed-card[data-qid="seed-q7"]')
    check(seed_draw.count() == 1 and '🎨 그림 요청' in seed_draw.inner_text(), '데모 시드 손그림 Q&A 카드 존재')
    seed_ok = seed_draw.evaluate("(el) => { const i = el.querySelector('img.drawing-img'); return !!i && i.src.startsWith('data:image/'); }")
    check(bool(seed_ok), '시드 손그림 strokes 가 캠버스로 렌더링됨')
    check(seed_draw.locator('.timelapse-btn').count() == 1, '시드 손그림 카드에 타임랩스 버튼')
    seed_draw.locator('.timelapse-btn').click()
    page.wait_for_selector('#timelapseModal:not([hidden])', timeout=4000)
    check(page.locator('#timelapseModal:not([hidden])').count() == 1, '시드 손그림 타임랩스 재생 열림')
    page.keyboard.press('Escape')
    page.wait_for_timeout(200)

    # ⏱️ 60초 타이머 단계(warn→danger) + 만료 시 자동 반납
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=4000)
    free_card = page.locator('.wait-card[data-claim="free"]').first
    expire_qid = free_card.get_attribute('data-qid')
    free_card.locator('[data-action="claim"]').click()
    page.wait_for_selector('[data-claim-timer]', timeout=4000)
    page.evaluate('''() => { const n = document.querySelector('[data-claim-timer]'); n.setAttribute('data-claim-at', String(Date.now() - 46000)); }''')
    page.wait_for_timeout(650)
    lv = page.get_attribute('[data-claim-timer]', 'data-level')
    cls = page.get_attribute('[data-claim-timer]', 'class') or ''
    check(lv == 'warn' and 'is-warn' in cls, '타이머 ≤15초 → 호박색 warn 단계', f'{lv} / {cls}')
    page.evaluate('''() => { const n = document.querySelector('[data-claim-timer]'); n.setAttribute('data-claim-at', String(Date.now() - 56000)); }''')
    page.wait_for_timeout(650)
    lv = page.get_attribute('[data-claim-timer]', 'data-level')
    cls = page.get_attribute('[data-claim-timer]', 'class') or ''
    check(lv == 'danger' and 'is-danger' in cls, '타이머 ≤5초 → 빨간 펄스 danger 단계', f'{lv} / {cls}')
    # 실제 만료: 저장된 claim.at 을 60초 직전으로 되돌리고 새로고침 → 자동 반납 + 토스트
    page.evaluate('''(id) => { const s = JSON.parse(localStorage.getItem('humanai:demo:v1')); s.questions.find(q => q.id === id).claim.at = Date.now() - 59850; localStorage.setItem('humanai:demo:v1', JSON.stringify(s)); }''', expire_qid)
    page.reload(wait_until='domcontentloaded')
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    page.wait_for_function("document.querySelector('#toast').textContent.includes('60초가 지나 질문이 대기실로 돌아갔어요!')", timeout=6000)
    check(True, '60초 경과 → 자동 반납 토스트')
    page.wait_for_timeout(500)
    exp_q = page.evaluate("(id) => JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.find(q => q.id === id)", expire_qid)
    check(exp_q.get('status') == 'waiting' and exp_q.get('claim') is None, '60초 만료 → 점유 해제되어 대기실로 반환', str(exp_q.get('claim')))
    page.click('.tab[data-view="answer"]')
    page.wait_for_selector('#waitingList', timeout=4000)
    check(page.locator(f'.wait-card[data-qid="{expire_qid}"]').get_attribute('data-claim') == 'free', '만료된 질문은 다른 알바가 다시 집을 수 있음')
    ctx.close()

    # ── 모바일: 🆘 위기 카드 → 🎨 손그림 질문/답장 → ⏳ 3분 대기 취소·환불
    ctx_m = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    force_demo(ctx_m)
    mp = ctx_m.new_page()
    attach_error_logger(mp, 'v11-mobile')
    boot(mp, base)

    q_before = mp.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.length")
    mp.fill('#questionInput', '요즘 죽고 싶어서 너무 힘들어')
    mp.click('#sendQuestion')
    mp.wait_for_selector('#crisisCard', timeout=4000)
    cc_text = mp.inner_text('#crisisCard')
    check('많이 힘드셨겠어요' in cc_text, '위기 카드 차분한 제목')
    check('자살예방 상담전화' in cc_text and '109' in cc_text, '위기 카드 · 자살예방 상담전화 109')
    check('정신건강 위기상담 전화' in cc_text and '1577-0199' in cc_text, '위기 카드 · 정신건강 위기상담 전화 1577-0199')
    check('청소년전화' in cc_text and '1388' in cc_text, '위기 카드 · 청소년전화 1388')
    check('24시간' in cc_text, '위기 카드 24시간 안내')
    check(mp.locator('#crisisCard a[href="tel:109"]').count() == 1, 'tel:109 링크')
    check(mp.locator('#crisisCard a[href="tel:15770199"]').count() == 1, 'tel:15770199 링크')
    check(mp.locator('#crisisCard a[href="tel:1388"]').count() == 1, 'tel:1388 링크')
    check('AI' not in cc_text, '위기 카드에 AI 페르소나·농담 없음')
    check(ticket_text(mp) == '🎟️ 질문권 2', '위기 키워드 → 질문권 차감 없음(2 유지)', ticket_text(mp))
    check(mp.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.length") == q_before, '위기 키워드 → 질문이 대기실/Firestore에 저장되지 않음')
    check(mp.locator('.msg-user').count() == 0, '위기 키워드 → 내 질문 말풍선 전송 안 됨')
    check(mp.input_value('#questionInput') == '', '위기 키워드 입력창 비워짐')
    ov = mp.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(ov <= 1, '모바일 위기 카드 가로 오버플로 없음', ov)
    mp.wait_for_timeout(200)
    shot(mp, 'mobile_11_crisis_card.png')
    mp.click('.tab[data-view="answer"]')
    mp.wait_for_selector('#waitingList', timeout=4000)
    check(mp.locator('.wait-card', has_text='죽고 싶어').count() == 0, '위기 질문은 대기실에 뜨지 않음')
    mp.click('.tab[data-view="chat"]')
    mp.wait_for_selector('#crisisCard', timeout=3000)

    # 🎨 모바일 손그림 요청 → 캠버스 그리기 → 답장 → 채팅 손그림 카드
    mp.click('#askModeSwitch .mode-pill[data-kind="drawing"]')
    mp.fill('#questionInput', '호시노 이치카를 귀엽게 그려줘!')
    mp.click('#sendQuestion')
    mp.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check(ticket_text(mp) == '🎟️ 질문권 1', '모바일 손그림 요청 → 질문권 2→1', ticket_text(mp))
    mp.click('.tab[data-view="answer"]')
    mp.wait_for_selector('#waitingList', timeout=4000)
    m_draw_card = mp.locator('.wait-card', has_text='호시노 이치카를 귀엽게').first
    check(m_draw_card.locator('.kind-badge').count() == 1, '모바일 손그림 요청 카드 배지')
    m_draw_card.locator('[data-action="claim"]').click()
    mp.wait_for_selector('#drawingCanvas', timeout=5000)
    ov2 = mp.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(ov2 <= 1, '모바일 손그림 에디터 가로 오버플로 없음', ov2)
    m_box = mp.locator('#drawingCanvas').bounding_box()
    def m_line(x1, y1, x2, y2, steps=6):
        mp.evaluate("document.querySelector('#drawingCanvas').scrollIntoView({block: 'center', behavior: 'instant'})")
        mp.wait_for_timeout(60)
        b = mp.locator('#drawingCanvas').bounding_box()
        mp.mouse.move(b['x'] + b['width'] * x1, b['y'] + b['height'] * y1)
        mp.mouse.down()
        for s in range(1, steps + 1):
            mp.mouse.move(b['x'] + b['width'] * (x1 + (x2 - x1) * s / steps),
                          b['y'] + b['height'] * (y1 + (y2 - y1) * s / steps))
        mp.mouse.up()
    mp.locator('#drawingCanvas').scroll_into_view_if_needed()
    m_line(0.5, 0.24, 0.7, 0.34, 5)
    m_line(0.7, 0.34, 0.76, 0.56, 5)
    m_line(0.76, 0.56, 0.62, 0.74, 5)
    m_line(0.62, 0.74, 0.38, 0.74, 5)
    m_line(0.38, 0.74, 0.24, 0.56, 5)
    m_line(0.24, 0.56, 0.3, 0.34, 5)
    m_line(0.3, 0.34, 0.5, 0.24, 5)
    m_line(0.32, 0.34, 0.27, 0.14, 3)
    m_line(0.27, 0.14, 0.4, 0.26, 3)
    m_line(0.68, 0.34, 0.73, 0.14, 3)
    m_line(0.73, 0.14, 0.6, 0.26, 3)
    mp.click('.size-btn[data-size="12"]')
    m_line(0.42, 0.48, 0.42, 0.51, 2)
    m_line(0.58, 0.48, 0.58, 0.51, 2)
    mp.click('.size-btn[data-size="6"]')
    m_line(0.46, 0.58, 0.5, 0.62, 3)
    m_line(0.5, 0.62, 0.54, 0.58, 3)
    mp.click('.swatch[data-color="#ec4899"]')
    m_line(0.28, 0.58, 0.36, 0.6, 3)
    m_line(0.72, 0.58, 0.64, 0.6, 3)
    mp.fill('#drawingCaption', '이치카 냥이 완성! 🐱')
    mp.click('#sendDrawingReply')
    mp.wait_for_function("document.querySelector('#toast').textContent.includes('그림 답장 완료')", timeout=6000)
    mp.click('.tab[data-view="chat"]')
    mp.wait_for_selector('.msg-ai .bubble-drawing img.drawing-img', timeout=5000)
    check(mp.is_visible('.msg-ai .timelapse-btn'), '모바일 채팅 손그림 답장 + 타임랩스 버튼')
    mp.evaluate("document.querySelector('.msg-ai .bubble-drawing').scrollIntoView({block: 'center'})")
    ov3 = mp.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(ov3 <= 1, '모바일 손그림 답장 가로 오버플로 없음', ov3)
    mp.wait_for_timeout(250)
    shot(mp, 'mobile_10_drawing_reply.png')
    mp.click('.msg-ai .timelapse-btn')
    mp.wait_for_selector('#timelapseModal:not([hidden])', timeout=4000)
    check(mp.is_visible('#timelapseCanvas'), '모바일 타임랩스 오버레이 열림')
    mp.keyboard.press('Escape')
    mp.wait_for_function("document.querySelector('#timelapseModal').hidden === true", timeout=3000)

    # ⏳ 3분 대기 취소 & 질문권 환불 (쿨다운 리셋 후 새 질문)
    set_local(mp, 'humanai:cooldowns', None)
    mp.reload(wait_until='domcontentloaded')
    mp.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    mp.wait_for_selector('.msg-ai .bubble-drawing', timeout=5000)
    check(ticket_text(mp) == '🎟️ 질문권 2', '손그림 답장 보상 후 질문권 2', ticket_text(mp))
    mp.fill('#questionInput', '3분 넘게 기다리다 취소할 질문')
    mp.click('#sendQuestion')
    mp.wait_for_function("document.querySelector('#toast').textContent.includes('전송 완료')", timeout=5000)
    check(ticket_text(mp) == '🎟️ 질문권 1', '취소용 질문 전송 → 질문권 2→1', ticket_text(mp))
    refund_btn = mp.locator('[data-refund-qid]')
    check(refund_btn.count() == 1 and refund_btn.is_hidden(), '대기 3분 전에는 질문 취소 버튼 숨김')
    wait_qid = mp.evaluate("JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.find(q => q.askedBy !== 'seed' && q.status === 'waiting' && q.text.includes('취소할 질문')).id")
    mp.evaluate('''(id) => { const s = JSON.parse(localStorage.getItem('humanai:demo:v1')); s.questions.find(q => q.id === id).createdAt = Date.now() - 181000; localStorage.setItem('humanai:demo:v1', JSON.stringify(s)); }''', wait_qid)
    mp.reload(wait_until='domcontentloaded')
    mp.wait_for_function('window.__HUMANAI_READY__ === true', timeout=15000)
    mp.wait_for_selector('[data-refund-qid]:not([hidden])', timeout=4000)
    check(mp.is_visible('[data-refund-qid]') and '질문 취소 & 질문권 환불' in mp.inner_text('[data-refund-qid]'), '3분 경과 → 질문 취소 & 질문권 환불 버튼 표시')
    mp.click('[data-refund-qid]')
    mp.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 1장을 돌려드렸어요')", timeout=5000)
    check(True, '질문 취소 & 환불 토스트')
    check(ticket_text(mp) == '🎟️ 질문권 2', '환불 후 질문권 1→2', ticket_text(mp))
    mp.wait_for_timeout(400)
    wq = mp.evaluate("(id) => JSON.parse(localStorage.getItem('humanai:demo:v1')).questions.find(q => q.id === id)", wait_qid)
    check(wq.get('status') == 'canceled', '취소된 질문 status=canceled')
    check(mp.locator('.msg-user', has_text='취소할 질문').count() == 0, '취소된 질문은 채팅에서 사라짐')
    check(mp.locator('[data-crisis-card]').count() == 0, '평소 질문에는 위기 카드 표시 안 됨')
    refunded_flag = mp.evaluate("(id) => { const m = JSON.parse(localStorage.getItem('humanai:refundedQuestions') || '{}'); return !!m[id]; }", wait_qid)
    check(bool(refunded_flag), '환불 기록 저장 (중복 환불 방지)')
    mp.click('.tab[data-view="answer"]')
    mp.wait_for_selector('#waitingList', timeout=4000)
    check(mp.locator('.wait-card', has_text='취소할 질문').count() == 0, '취소된 질문은 대기실에서도 제외')
    mp.click('.tab[data-view="feed"]')
    mp.wait_for_selector('.feed-card', timeout=4000)
    check(mp.locator('.feed-card', has_text='취소할 질문').count() == 0, '취소된 질문은 피드에서도 제외')
    ctx_m.close()

    # 일상 과장 표현은 위기 키워드로 오탐하지 않음
    ctx_s = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    force_demo(ctx_s)
    safe_p = ctx_s.new_page()
    attach_error_logger(safe_p, 'v11-safe')
    boot(safe_p, base)
    safe_p.fill('#questionInput', '배고파 죽겠다 오늘 뭐 먹지')
    safe_p.click('#sendQuestion')
    safe_p.wait_for_selector('.msg-user .bubble-user', timeout=5000)
    check(safe_p.locator('#crisisCard').count() == 0, '일상 과잭 표현(배고파 죽겠다)은 위기 카드 오탑 없음')
    ctx_s.close()
    browser.close()


# ════════════════════════════════════════════════════════════════════
def main():
    srv, base = test_static()
    try:
        with sync_playwright() as pw:
            desktop_flow(pw, base)
            two_tab_flow(pw, base)
            mobile_flow(pw, base)
            fallback_flow(pw, base)
            referral_flow(pw, base)
            auth_flow(pw, base)
            admin_flow(pw, base)
            v11_flow(pw, base)
    finally:
        srv.shutdown()

    section('콘솔 오류 · 최종 결과')
    check(len(console_errors) == 0, '모든 페이지에서 console.error / pageerror 0건', ' / '.join(console_errors[:5]))
    shots = sorted(p.name for p in SHOTS.glob('*.png'))
    print('  스크린샷:', ', '.join(shots))
    print('\n════════════════════════════════════════')
    print(f'통과: {passed}  실패: {len(failures)}')
    if failures:
        print('실패 목록:')
        for f in failures:
            print('  -', f)
        sys.exit(1)
    print('모든 E2E 테스트 통과 ✅')


if __name__ == '__main__':
    main()
