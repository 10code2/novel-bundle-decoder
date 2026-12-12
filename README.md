# novel-bundle-decoder

针对「**字体混淆 + 传输层阻断**」类小说站的抓取方案：在浏览器控制台把「乱码正文 + 每章配套字体」打包成一个 JSON，再用本地脚本离线解码成可读 txt。

分成两步而不是一个纯 HTTP 脚本，是被目标站的两个限制逼出来的：

1. **传输层**：该站的章节页对非浏览器客户端在 TLS/SNI 层直接重置连接（`ConnectionResetError 10054`），`requests` / `curl` 都拿不到 HTML。浏览器的手里已经有可用连接，于是把抓取放在浏览器里做。
2. **正文混淆**：正文不是正常汉字，而是私有区码位（U+E000 起），靠每章各自的 `AntiScraping*.woff2` 字体映射回真字。**字体必须跟正文一起保存**，否则事后无从还原——这也是为什么打包成 JSON 而不是直接存 txt。

## 工作流

```
浏览器（小说章节页，F12 → Console）
   └── 粘贴 bundle_500.js
         ├── 读目录，取前 N 章链接
         ├── 逐章 fetch 正文 HTML + 找到该章的 woff2（转 base64）
         └── 下载 bundle_<slug>_1_<章数>.json

本地
   └── python decode_bundles.py --dir <数据包目录>
         └── 解析每章字体 cmap → 码位还原 → 输出「<书名>全集.txt」
```

## 快速开始

**第一步：浏览器抓包**

1. 打开目标站的任意章节页或目录页
2. `F12` → Console，整段粘贴 `bundle_500.js`，回车
3. 等待进度日志，结束后会自动下载 `bundle_<slug>_1_<N>.json`

脚本里的可调参数在开头几行：

```js
const END = 500;        // 抓前多少章
const DELAY = 250;      // 每章间隔毫秒
const RETRY = 3;        // 失败重试次数
```

抓不完就分批：把 `END` 改小、改起始位置，或者等它跑完再跑一次（解码端按章号去重合并）。

**第二步：本地解码**

```bash
pip install fonttools brotli

# 默认读 ~/Downloads 下的 bundle_*.json
python decode_bundles.py

# 指定目录和文件名
python decode_bundles.py --dir "D:/downloads" --pattern "bundle_xxx_*.json"

# 单本时指定输出名
python decode_bundles.py --out "我的书.txt"
```

输出写到**当前工作目录**的 `<书名>全集.txt`。

## 数据包结构

```json
{
  "book": "书名",
  "author": "作者",
  "slug": "book-slug",
  "source": "https://站点/book/<id>/<slug>",
  "chapters": [
    {
      "no": 1,
      "title": "第一章 xxx",
      "text": "私有区乱码正文…",
      "font": { "b64": "<woff2 的 base64>", "url": "https://站点/.../AntiScraping.woff2" }
    }
  ]
}
```

## 解码原理

关键点：这类站点的字体不是「把字形画成别的样子」，而是**把真字的 glyph 换到另一个码位上**。woff2 的 `cmap` 表里，glyph 名直接写着真字的 Unicode：

```
码位 U+E12A  ->  glyph 名 uni6B7B  ->  真字「死」(U+6B7B)
```

所以解码不需要图像识别，也不需要猜，读表就行：

```python
cmap = TTFont(io.BytesIO(raw)).getBestCmap()
for cp, glyph_name in cmap.items():
    m = re.match(r"uni([0-9A-Fa-f]{4,6})", glyph_name)
    if m:
        mp[cp] = chr(int(m.group(1), 16))
```

然后逐字符替换。每章字体不同，所以字体必须逐章保存、逐章解码——不能拿一章的映射表套另一章。

解码完会统计「没有映射到的字符」：如果全是 0，说明正文完整；如果有残留，通常是字体没抓到（`findFont` 失败会打印警告）或字体里 glyph 命名不规范。

## 已知限制

- 只适用于「glyph 名带真字」的混淆方式。如果站点改用「字形不同但码位正常」或直接把字渲染成图片，这套就失效了（图片字需要另一套像素匹配方案）
- 依赖浏览器环境：必须在目标站页面里运行，跨域、登录态都由浏览器现有会话承担
- `div.reader-content` / `article` 是正文容器的默认选择器，换站时需要确认
- 分批抓取会产生多个 JSON，解码端按 `slug + 章号` 合并去重

## 免责声明

本项目仅用于**技术学习与研究**，演示浏览器端抓取、webfont cmap 解析等通用技术。

使用者应自行确认目标站的 `robots.txt`、服务条款及所在地版权法规，并对自己的使用行为负责。请勿用于批量转载、二次分发或商业用途。作者不对使用本工具产生的任何后果承担责任。

## License

[MIT](LICENSE)