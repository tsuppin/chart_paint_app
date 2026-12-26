# chart_paint_app

画像に線・図形・文字を書き込んで保存する、ブラウザだけで動くペイントアプリ。
画像は端末内で処理し、外部には送信しない。

## 使い方

`index.html` をブラウザで開く。ビルドは不要。

- 2本指: 拡大縮小と移動
- 移動ツールで図形を選ぶと「削除」ボタンが出る
- 透過ボタンの長押し: 透過度の詳細設定

| キー | 操作 |
| --- | --- |
| Ctrl+Z | 元に戻す |
| Ctrl+Y / Ctrl+Shift+Z | やり直す |
| Delete | 選択した図形を削除 |
| G | グリッド表示の切替 |
| Ctrl+Enter / Esc | 文字入力の確定 / 取り消し |

## 制限

- 長辺が 3000px を超える画像は縮小して開き、保存も縮小後のサイズになる
- 編集内容は自動保存されない。アプリごと終了すると消える
- HEIC など、ブラウザが対応していない形式は開けない

## テスト

```
pip install playwright pillow
playwright install chromium
python tests/test_app.py
```

インストール済みの Chrome を使う場合は、環境変数 `CHROME_PATH` に実行ファイルのパスを指定する。

## ファイルを変更したら

`index.html` の `script.js?v=` と `paint_styles.css?v=` の番号を上げる（古いキャッシュの表示を防ぐため）。

## ライセンス表記

アイコン: Font Awesome Free 6.4.0 (CC BY 4.0) https://fontawesome.com
