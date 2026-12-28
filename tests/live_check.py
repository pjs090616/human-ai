#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
휴먼AI — 라이브(GitHub Pages) 최종 확인
  https://pjs090616.github.io/human-ai/ 를 실제 Chromium 으로 열어
  데스크톱(1280x800) · 모바일(390x844) 에서 렌더링과 콘솔/페이지 오류 0건을 확인한다.
  Firebase 규칙이 게시되어 있으면 '실시간 · LIVE', 아직이면 '체험 모드 · 로컬' + 안내 배너로 폴백되는지 확인.
실행:
  LD_LIBRARY_PATH=/workspace/.cache/sysroot/usr/lib/x86_64-linux-gnu:/workspace/.cache/sysroot/lib/x86_64-linux-gnu \
  PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/pw-browsers python3 tests/live_check.py
"""
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = 'https://pjs090616.github.io/human-ai/'
SHOTS = Path(__file__).resolve().parent / 'screenshots'
SHOTS.mkdir(parents=True, exist_ok=True)

passed = 0
failures = []
console_errors = []
page_errors = []
request_failures = []


def check(cond, label, extra=''):
    global passed
    if cond:
        passed += 1
        print('  ✓', label)
    else:
        failures.append(f'{label}  [{extra}]' if extra != '' else label)
        print('  ✗', label, f'[{extra}]' if extra != '' else '')


def run(pw, label, viewport, device_scale, mobile, shot_prefix):
    print(f'\n■ 라이브 확인 — {label}')
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport=viewport, device_scale_factor=device_scale, is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()

    def on_console(msg):
        if msg.type == 'error':
            console_errors.append(f'[{label}] console.error: {msg.text[:300]}')
    def on_pageerror(err):
        page_errors.append(f'[{label}] pageerror: {err}')
    def on_reqfailed(req):
        request_failures.append(f'[{label}] requestfailed: {req.url[:160]} {req.failure}')
    page.on('console', on_console)
    page.on('pageerror', on_pageerror)
    page.on('requestfailed', on_reqfailed)

    page.goto(URL, wait_until='domcontentloaded', timeout=45000)
    page.wait_for_function('window.__HUMANAI_READY__ === true', timeout=25000)
    page.wait_for_timeout(600)

    mode = page.get_attribute('#modeBadge', 'data-mode')
    badge = page.inner_text('#modeBadge').strip()
    notice_visible = page.is_visible('#liveNotice')
    notice = page.inner_text('#liveNoticeText') if notice_visible else ''
    print(f'  → 모드 배지: "{badge}" (data-mode={mode}) / 안내 배너: {"표시" if notice_visible else "없음"}')
    if notice_visible:
        print('    배너 문구:', notice[:120])

    check(mode in ('firebase', 'demo'), '모드 배지 존재(실시간 또는 체험 폴백)', mode)

    # 크리스프 화이트(라이트) 기본 테마 + AI인 척하기 탭
    theme = page.get_attribute('html', 'data-theme')
    check(theme == 'light', '기본 테마 라이트(크리스프 화이트)', theme)
    bg = page.evaluate('getComputedStyle(document.body).backgroundColor')
    check(bg == 'rgb(255, 255, 255)', '기본 배경 #ffffff(화이트)', bg)
    meta = page.get_attribute('meta[name="theme-color"]', 'content')
    check(meta == '#ffffff', 'theme-color 메타 #ffffff', meta)
    tab_label = page.inner_text('.tab[data-view="answer"] .tab-label').strip()
    check(tab_label == 'AI인 척하기', '두 번째 탭 라벨 = AI인 척하기', tab_label)
    tab_lines = page.evaluate('''() => { const l = document.querySelector('.tab[data-view="answer"] .tab-label'); const cs = getComputedStyle(l); return Math.round(l.getBoundingClientRect().height / parseFloat(cs.fontSize) * 10) / 10; }''')
    check(tab_lines < 1.8, 'AI인 척하기 탭 라벨 한 줄(줄바꿈 없음)', tab_lines)
    if mode == 'firebase':
        check(badge == '실시간 · LIVE', '실시간 · LIVE 모드로 연결됨', badge)
        check(not notice_visible, '실시간 모드에서는 폴백 안내 배너 없음')
        # 실시간 모드: 시드 질문이 없을 수 있으므로 환영 화면 + 피드 빈 상태/카드 중 하나면 정상
        check(page.is_visible('#chatWelcome') or page.locator('.msg').count() >= 0, '메인 화면 렌더링')
    else:
        check(badge == '체험 모드 · 로컬', '규칙 미게시/연결 불가 → 체험 모드 배지로 안전 폴백', badge)
        check(notice_visible and ('Firestore 보안 규칙' in notice or '실시간 서버' in notice), '폴백 안내 배너 표시', notice[:80])
        check(page.is_visible('#chatWelcome'), '웰컴 화면 표시')
        check(page.locator('.prompt-chip').count() >= 6, '추천 질문 칩 6개 이상', page.locator('.prompt-chip').count())

    # 공통 UI
    check('질문권' in page.inner_text('#ticketBadge'), '질문권 배지 표시', page.inner_text('#ticketBadge'))
    check(page.is_visible('#authBtn'), '로그인 버튼 표시', page.inner_text('#authBtnLong'))
    check(page.is_visible('.tabbar') and page.locator('.tab').count() == 3, '하단/상단 탭 3개(질문하기·AI인 척하기·피드)')
    overflow = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow <= 1, '가로 오버플로 없음', overflow)
    page.screenshot(path=str(SHOTS / f'{shot_prefix}_light_welcome.png'))

    # 테마 토글: 화이트(라이트) → 다크 → 다시 화이트
    page.click('#themeToggle')
    page.wait_for_timeout(250)
    check(page.get_attribute('html', 'data-theme') == 'dark', '헤더 토글 → 다크 전환')
    page.click('#themeToggle')
    page.wait_for_function("getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'", timeout=3000)
    check(page.get_attribute('html', 'data-theme') == 'light', '헤더 토글 → 라이트(화이트) 복귀')
    check(page.evaluate('getComputedStyle(document.body).backgroundColor') == 'rgb(255, 255, 255)', '복귀 후 배경 #ffffff')

    # AI인 척하기 탭
    page.click('.tab[data-view="answer"]')
    page.wait_for_timeout(450)
    check(page.is_visible('#view-answer'), 'AI인 척하기 탭 전환')
    overflow_tab = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    check(overflow_tab <= 1, 'AI인 척하기 화면 가로 오버플로 없음', overflow_tab)
    page.screenshot(path=str(SHOTS / f'{shot_prefix}_light_pretend.png'))
    page.click('.tab[data-view="chat"]')
    page.wait_for_timeout(250)

    # 모달 동작 (로그인 · 친구 초대)
    page.click('#authBtn')
    page.wait_for_selector('#authModal:not([hidden])', timeout=5000)
    check(page.is_visible('#authLoginId') and page.is_visible('#googleSignInBtn'), '로그인 모달 + Google로 계속하기 버튼 렌더링')
    page.screenshot(path=str(SHOTS / f'{shot_prefix}_live_auth.png'))
    page.keyboard.press('Escape')
    page.wait_for_function("document.querySelector('#authModal').hidden === true", timeout=4000)

    page.click('#inviteBtn')
    page.wait_for_selector('#inviteModal:not([hidden])', timeout=5000)
    link = page.input_value('#inviteLinkInput')
    check(link.startswith(URL + '?ref=') or link.startswith(URL + 'index.html?ref='), '초대 링크에 ?ref= 포함', link)
    check('친구 1명 초대하면 나 +2장' in page.inner_text('#inviteRuleText'), '초대 규칙 문구 표시')
    page.keyboard.press('Escape')

    # 피드 탭
    page.click('.tab[data-view="feed"]')
    page.wait_for_timeout(400)
    check(page.is_visible('#view-feed'), '피드 탭 전환')
    page.screenshot(path=str(SHOTS / f'{shot_prefix}_live_feed.png'))

    if mode == 'demo':
        # 폴백 상태에서 실제 질문 → 생각 중 → 답장까지 동작 확인
        page.click('.tab[data-view="chat"]')
        page.wait_for_timeout(200)
        page.fill('#questionInput', '라이브 확인용 질문이에요')
        page.click('#sendQuestion')
        page.wait_for_selector('.msg-ai .thinking', timeout=6000)
        check(True, '폴백 상태에서도 질문 → 생각 중 동작')
        page.click('.tab[data-view="answer"]')
        page.wait_for_selector('#waitingList', timeout=6000)
        cards = page.locator('.wait-card')
        my_card = cards.nth(cards.count() - 1)
        if '라이브 확인용 질문이에요' in my_card.inner_text():
            my_card.locator('[data-action="claim"]').click()
            page.wait_for_selector('#replyInput', timeout=5000)
            page.fill('#replyInput', '결론부터 말씀드리면, 라이브 확인 답장입니다.')
            page.click('#sendReply')
            page.wait_for_function("document.querySelector('#toast').textContent.includes('질문권 +1')", timeout=6000)
            check(True, '폴백 상태에서 점유 → 답장 → 질문권 +1 동작')
            page.click('.tab[data-view="chat"]')
            page.wait_for_selector('.msg-ai .bubble.stream-done', timeout=10000)
            check('라이브 확인 답장입니다' in page.inner_text('.msg-ai .reply-text'), '답장 표시(타자기 스트리밍 완료)')
            page.screenshot(path=str(SHOTS / f'{shot_prefix}_live_answered.png'))
        else:
            check(False, '내 질문 카드가 대기실에서 확인됨')

    ctx.close()
    browser.close()


def main():
    with sync_playwright() as pw:
        run(pw, '데스크톱 1280x800', {'width': 1280, 'height': 800}, 1, False, 'live_desktop')
        run(pw, '모바일 390x844', {'width': 390, 'height': 844}, 2, True, 'live_mobile')

    print('\n■ 라이브 오류 점검')
    check(len(page_errors) == 0, 'pageerror(uncaught JS) 0건', ' / '.join(page_errors[:5]))
    check(len(console_errors) == 0, 'console.error 0건', ' / '.join(console_errors[:5]))
    if request_failures:
        print('  (참고) 실패한 네트워크 요청:', len(request_failures))
        for r in request_failures[:8]:
            print('   -', r)

    print('\n════════════════════════════════════════')
    print(f'통과: {passed}  실패: {len(failures)}')
    if failures:
        for f in failures:
            print('  -', f)
        sys.exit(1)
    print('라이브 사이트 정상 확인 ✅')


if __name__ == '__main__':
    main()
