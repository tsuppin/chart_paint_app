"""chart_paint_app のブラウザテスト。使い方は README.md を参照。"""
import io
import os
import sys
import tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
URL = 'http://app.test/'
# テスト時だけ内部状態を覗けるようにする（配布する script.js には含まれない）
HOOK = '''window.__t = {
  get shapes(){return shapes}, get undo(){return undoStack.length}, get pages(){return pages},
  get scale(){return viewScale}, get unit(){return sizeUnit}, get ready(){return pageReady}, get sel(){return selectedShape}, hitTest };
});'''
MIME = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript'}
results = []


def check(name, ok, info=''):
    results.append(ok)
    print('OK ' if ok else 'NG ', name, '' if ok else info)


def serve(route):
    url = route.request.url.split('?')[0]
    if not url.startswith(URL):
        return route.abort()  # 外部通信なしでも動くことを確認する
    path = ROOT / (url[len(URL):] or 'index.html')
    if not path.is_file():
        return route.fulfill(status=404)
    body = path.read_text(encoding='utf8')
    if path.name == 'script.js':
        body = body[:body.rstrip().rfind('});')] + HOOK
    route.fulfill(body=body, content_type=MIME[path.suffix] + '; charset=utf-8')


class App:
    def __init__(self, browser, mobile=True, init=None):
        size = {'width': 412, 'height': 800} if mobile else {'width': 1280, 'height': 800}
        ctx = browser.new_context(viewport=size, has_touch=mobile, is_mobile=mobile)
        self.pg = ctx.new_page()
        self.errors, self.dialogs, self.accept = [], [], True
        self.pg.on('pageerror', lambda e: self.errors.append(str(e)))
        self.pg.on('dialog', self._dialog)
        self.pg.route('**/*', serve)
        if init:
            self.pg.add_init_script(init)
        self.pg.goto(URL)
        self.pg.wait_for_timeout(150)
        self.cdp = ctx.new_cdp_session(self.pg)

    def _dialog(self, d):
        self.dialogs.append(d.type)
        d.accept() if self.accept else d.dismiss()

    def js(self, code): return self.pg.evaluate(code)
    def n(self): return self.js('__t.shapes.length')
    def click(self, sel): self.pg.click(sel)

    def load(self, *files, wait=700):
        self.dialogs.clear()
        self.pg.set_input_files('#image-upload', [str(f) for f in files])
        self.pg.wait_for_timeout(wait)

    def touch(self, kind, *pts):
        self.cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [
            {'x': x, 'y': y, 'id': i} for i, (x, y) in enumerate(pts)]})
        self.pg.wait_for_timeout(25)

    def swipe(self, a, b, n=6):
        self.touch('touchStart', a)
        for i in range(1, n + 1):
            self.touch('touchMove', (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n))
        self.touch('touchEnd')

    def tap(self, p):
        self.touch('touchStart', p)
        self.touch('touchEnd')
        self.pg.wait_for_timeout(60)

    def pinch(self, a, b):
        self.touch('touchStart', a)
        self.touch('touchStart', a, b)
        self.touch('touchMove', (a[0] - 10, a[1] - 10), (b[0] + 10, b[1] + 10))
        self.touch('touchEnd')
        self.pg.wait_for_timeout(60)

    def drag(self, a, b):
        m = self.pg.mouse
        m.move(*a); m.down(); m.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); m.move(*b); m.up()

    def save(self):
        with self.pg.expect_download() as d:
            self.click('#btn-save')
        return Image.open(d.value.path())


def run(b, tmp):
    def img(name, size=(1080, 1600), color='#ddddee'):
        p = tmp / name
        Image.new('RGB', size, color).save(p)
        return p
    a1, a2, big = img('a1.png'), img('a2.png'), img('big.png', (4000, 3000))
    bad = tmp / 'a3.heic'
    bad.write_bytes(b'not an image' * 50)
    textarea = "!!document.getElementById('temp-text-input')"

    # 未保存の編集の保護
    t = App(b, mobile=False)
    t.load(a1); t.load(a2); check('未編集なら確認しない', t.dialogs == [], t.dialogs)
    t.drag((200, 300), (300, 400)); t.accept = False; t.load(a1)
    check('キャンセルで編集が残る', t.dialogs == ['confirm'] and t.n() == 1, (t.dialogs, t.n()))
    t.accept = True; t.load(a1); check('承認で開き直す', t.dialogs == ['confirm'] and t.n() == 0)
    t.drag((200, 300), (300, 400)); t.save(); t.load(a1); check('保存後は確認しない', t.dialogs == [])
    t.load(a1, a2); t.drag((200, 300), (300, 400)); t.click('#btn-page-next'); t.pg.wait_for_timeout(400)
    t.accept = False; t.load(a1); check('別ページの編集も守る', t.dialogs == ['confirm'])
    t.accept = True; t.dialogs.clear(); t.pg.reload(); t.pg.wait_for_timeout(200)
    check('再読み込みで警告', t.dialogs == ['beforeunload'], t.dialogs)

    # 読めない画像
    t = App(b); t.load(a1, bad); t.swipe((100, 300), (250, 400))
    t.click('#btn-page-next'); t.pg.wait_for_timeout(400)
    check('読めない画像を知らせる', 'a3.heic' in t.pg.inner_text('#page-message'))
    t.swipe((100, 500), (250, 600)); check('失敗ページには描けない', t.n() == 0, t.n())
    t.click('#btn-save'); t.click('#btn-clear')
    t.click('#btn-page-prev'); t.pg.wait_for_timeout(300)
    check('前のページに混入しない', t.n() == 1 and not t.pg.is_visible('#page-message'), t.n())
    check('ページ復帰後も元に戻せる', t.js('__t.undo') == 2)
    check('エラーなし(読めない画像)', t.errors == [], t.errors)

    # 2本指操作
    t = App(b); t.load(a1); t.click('#btn-rect'); t.swipe((80, 300), (300, 450))
    t.click('#btn-fill'); t.pinch((150, 350), (250, 420)); check('ズームで塗りつぶさない', not t.js('__t.shapes[0].fill'))
    t.tap((190, 380)); check('タップで塗りつぶす', t.js('__t.shapes[0].fill') is True)
    t.click('#btn-text'); t.pinch((150, 550), (250, 620)); check('ズームで文字入力を開かない', not t.js(textarea))
    t.tap((150, 550)); check('タップで文字入力を開く', t.js(textarea))
    check('文字入力にフォーカス', t.js("document.activeElement.id") == 'temp-text-input')
    t = App(b); t.load(a1); t.click('#btn-rect'); t.swipe((80, 300), (200, 400)); x = t.js('__t.shapes[0].x')
    t.click('#btn-move'); t.touch('touchStart', (80, 350)); t.touch('touchMove', (120, 350)); t.touch('touchMove', (160, 350))
    t.touch('touchStart', (160, 350), (300, 500)); t.touch('touchEnd')
    check('移動中の2本指で位置が戻る', t.js('__t.shapes[0].x') == x and t.js('__t.undo') == 2)

    # 選択と削除
    t.click('#btn-pencil'); check('未選択なら削除ボタンなし', not t.pg.is_visible('#btn-delete-shape'))
    t.click('#btn-move'); r = t.js("(()=>{const r=document.getElementById('main-canvas').getBoundingClientRect(),s=__t.shapes[0];return [r.left+s.x*__t.scale,r.top+(s.y+s.h/2)*__t.scale]})()")
    t.tap(r); check('タップで選択し削除ボタン表示', t.pg.is_visible('#btn-delete-shape'))
    c = t.pg.locator('#btn-delete-shape').bounding_box()
    t.pg.touchscreen.tap(c['x'] + 20, c['y'] + 20); t.pg.wait_for_timeout(100)
    check('削除ボタンで消える', t.n() == 0 and not t.pg.is_visible('#btn-delete-shape'))
    t.click('#btn-undo'); check('削除を元に戻す', t.n() == 1)
    t.click('#btn-redo'); check('やり直す', t.n() == 0 and t.pg.is_disabled('#btn-redo'))
    check('エラーなし(2本指・削除)', t.errors == [], t.errors)

    # 大きい画像
    t = App(b); t.load(big, wait=1500)
    check('縮小を知らせる', '3000×2250' in t.pg.inner_text('#tool-status'), t.pg.inner_text('#tool-status'))
    box = t.js("(()=>{const r=document.getElementById('main-canvas').getBoundingClientRect();return [r.left,r.right]})()")
    check('画面幅に収まる', box[0] >= 0 and box[1] <= 412, box)
    t.click('#btn-line'); t.swipe((100, 250), (300, 250))
    w = t.js('__t.shapes[0].size*__t.scale'); check('線が画面上で約1px以上', w >= 1, w)
    hit = "!!__t.hitTest(__t.shapes[0].x1+500,__t.shapes[0].y1+%d/__t.scale)"
    check('指で選べる許容範囲', t.js(hit % 12) and not t.js(hit % 25))
    t = App(b); t.load(a1); check('通常画像の線幅は従来どおり', t.js('__t.unit') == 1, t.js('__t.unit'))

    # メモリ: ページの控えに画素データを持たない
    t = App(b, mobile=False); t.load(a1, a2, big); t.drag((200, 300), (300, 400))
    t.click('#btn-page-next'); t.pg.wait_for_timeout(500); t.click('#btn-page-next'); t.pg.wait_for_timeout(1000)
    check('控えに画素データなし', t.js("__t.pages.filter(p=>p.state).length===2 && !__t.pages.some(p=>p.state&&Object.values(p.state).some(v=>v instanceof ImageData))"))
    t.click('#btn-page-prev'); t.click('#btn-page-prev'); t.pg.wait_for_timeout(300)
    out = t.save(); check('戻って保存しても背景と線が残る', out.size == (1080, 1600) and out.convert('RGB').getpixel((900, 1500)) == (221, 221, 238) and len(out.convert('RGB').getcolors(99999)) > 1)

    # 塗りつぶし・当たり判定
    t = App(b, mobile=False); t.load(a1); t.click('#btn-rect')
    t.drag((300, 350), (400, 420)); t.drag((200, 280), (500, 500)); t.click('#btn-fill')
    t.click('[data-color="#ff4d4d"]'); t.pg.mouse.click(350, 380); t.click('[data-color="#3498db"]'); t.pg.mouse.click(350, 380)
    q = '__t.shapes.map(s=>[s.w<400,s.fillColor||null])'
    check('内側だけ塗り替わる', t.js(q) == [[True, '#3498db'], [False, None]], t.js(q))
    t.pg.mouse.click(230, 300); check('外側を塗っても内側が前面', [v[0] for v in t.js(q)] == [False, True] and t.js(q)[0][1] == '#3498db', t.js(q))
    t = App(b, mobile=False); t.load(a1); t.click('#btn-circle'); t.drag((300, 400), (500, 408))
    f = '(d=>{const s=__t.shapes[0];return !!__t.hitTest(s.x+s.w+d,s.y+s.h/2)})'
    check('平たい楕円の判定', not t.js(f + '(200)') and t.js(f + '(5)'))

    # 点・文字位置
    t.click('#btn-pencil'); n = t.n(); before = t.save(); t.pg.mouse.click(300, 550); after = t.save()
    check('タップで点を打てる', t.n() == n + 1 and before.tobytes() != after.tobytes())
    t = App(b, mobile=False); t.load(a1); t.click('[data-color="#ff4d4d"]'); t.click('#btn-text'); t.pg.mouse.click(300, 350); t.pg.wait_for_timeout(100); t.pg.keyboard.type('HHHH')

    def ink(cond):
        im = Image.open(io.BytesIO(t.pg.screenshot(clip={'x': 297, 'y': 349, 'width': 26, 'height': 15}))).convert('RGB')
        pts = [(x, y) for x in range(im.width) for y in range(im.height) if cond(im.getpixel((x, y)))]
        return min(p[0] for p in pts), min(p[1] for p in pts)
    p1 = ink(lambda c: c[0] > 180 and c[1] < 130)
    t.pg.keyboard.press('Control+Enter'); t.pg.wait_for_timeout(100)
    p2 = ink(lambda c: c[0] > 180 and c[1] < 130)
    check('確定しても文字がずれない', abs(p1[0] - p2[0]) <= 1 and abs(p1[1] - p2[1]) <= 1, (p1, p2))

    # 環境
    t = App(b, init="Object.defineProperty(window,'localStorage',{get(){throw new DOMException('denied','SecurityError')}})")
    t.load(a1); t.swipe((100, 300), (250, 400)); check('localStorage なしで動く', t.errors == [] and t.n() == 1, t.errors)
    t = App(b); t.load(a1); s0 = t.js('__t.scale'); t.pg.set_viewport_size({'width': 800, 'height': 412}); t.pg.wait_for_timeout(200)
    s1 = t.js('__t.scale'); t.pg.set_viewport_size({'width': 412, 'height': 800}); t.pg.wait_for_timeout(200)
    check('回転で合わせ直す', s1 != s0 and abs(t.js('__t.scale') - s0) < 1e-6, (s0, s1))
    t = App(b); check('アイコンが外部通信なしで出る', t.js("[...document.querySelectorAll('.tool-btn')].every(b=>b.querySelector('svg').getBoundingClientRect().width>5)"))
    t.click('#btn-blank')
    t.swipe((100, 300), (250, 400)); check('白紙に描ける', t.n() == 1 and t.js('__t.shapes[0].color') == '#1e1e1e')
    t.accept = True; t.load(a1); check('白紙の編集も守る', t.dialogs == ['confirm'])
    check('エラーなし(環境)', t.errors == [], t.errors)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None)
        run(browser, Path(d))
        browser.close()
    print(f'{sum(results)}/{len(results)} 件成功')
    sys.exit(0 if all(results) else 1)
