# novel-bundle-decoder

针对「**字体混淆 + 传输层阻断**」类小说站的抓取方案：在浏览器控制台把「乱码正文 + 每章配套字体」打包成 JSON，再用本地脚本离线解码成可读 txt。

分成两步而不是一个纯 HTTP 脚本，是被目标站的两个限制逼出来的：

1. **传输层**：该站的章节页对非浏览器客户端在 TLS/SNI 层直接重置连接（`ConnectionResetError 10054`），`requests` / `curl` 都拿不到 HTML。浏览器手里已经有可用连接，于是把抓取放在浏览器里做。
2. **正文混淆**：正文里约 **68%** 的汉字被替换成**辅助平面的生僻字**（实测码位 U+20000～U+2A6DD，全部落在 CJK 扩展 B 区，不是私有区），每章一套 924 字的替换表，靠该章自己的 `AntiScraping*.woff2` 字体映射回真字。**字体必须跟正文一起保存**，否则事后无从还原——这也是为什么打包成 JSON 而不是直接存 txt。

## 工作流

```
浏览器（打开该书任一页面，F12 → Console）
   └── 粘贴 bundle_full.js
         ├── 读 .pagination 分页提示（仅作参考，读不到也能抓）
         ├── 逐页试探 /catalog/2、/catalog/3… 直到某页无新章，收集全本目录
         ├── 逐章 fetch 正文 HTML + 找到该章 woff2（转 base64）
         └── 每 BATCH(100) 章下载一个 bundle_<slug>_<起>_<止>.json

本地
   └── python decode_bundles.py --dir <数据包目录>
         └── 解析每章字体 cmap → 码位还原 → 合并所有分包 → 输出「<书名>全集.txt」
```

## 快速开始

**第一步：浏览器抓包**

1. 打开目标站该书的任意页面（目录页 `/catalog` 最稳；在章节页运行也行，脚本会自己请求目录）
2. `F12` → Console，整段粘贴 `bundle_full.js`，回车
3. 等进度日志跑完，会陆续下载多个 `bundle_<slug>_<起>_<止>.json`。**首次运行浏览器通常会拦「下载多个文件」，要在地址栏右侧点允许**，否则只有第一个包落地

脚本顶部可调参数：

```js
const START = 1, END = 99999;   // 章节范围：只抓一段就改这里
const BATCH = 100;              // 每个数据包多少章
const DELAY = 250, RETRY = 3;   // 每章间隔(ms)、失败重试次数
const BOOK_NAME = '', AUTHOR = '';  // 书名/作者识别错了才手填
```

**第二步：本地解码**

```bash
# Python 3.9+（fonttools 的要求）；实测 3.14.6 正常，brotli 有 cp314 wheel
# 若 pip 报 "No matching distribution"，先 pip install -U pip 再试
pip install -r requirements.txt   # 等价于 pip install "fonttools>=4.40" "brotli>=1.1"

# 默认读 ~/Downloads 下的 bundle_*.json
python decode_bundles.py

# 指定目录和文件名
python decode_bundles.py --dir "D:/downloads" --pattern "bundle_xxx_*.json"

# 单本时指定输出名
python decode_bundles.py --out "我的书.txt"
```

输出写到**当前工作目录**的 `<书名>全集.txt`。

## 目录翻页与分批

站点目录一页放不下整本书，脚本用三层策略拿全本目录：

1. 读 `.pagination` / `nav` 里的链接和纯数字文本，推断总页数（只作提示，不硬依赖）
2. 从 `/catalog/2` 开始逐页试探，**某页去重后没有新章节就停**（不靠页数猜，靠内容判断）
3. 兜底上限 `max(50, 提示页数 + 5)`，防止 URL 拼错时无限循环

正文按 `BATCH=100` 章分包下载。分包不是可选项：实测每章约 **165 KB**，其中字体 base64 占 **93%**，一本 3000 章的书打成单包会接近 **480 MB**，浏览器那一侧不现实。解码端按 `slug + 章号` 合并去重，**分几包、抓几次都不影响结果**：

```bash
# 只抓了 1-300 章，后来改了 START=301 再抓一次
# 两个包丢进同一目录，一条命令就拼成整本
python decode_bundles.py --dir "D:/downloads"
```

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
      "text": "辅助平面乱码正文（U+20000 起的生僻字）…",
      "font": { "b64": "<woff2 的 base64>", "url": "https://站点/.../AntiScraping.woff2" }
    }
  ]
}
```

## 解码原理

关键点：这类站点的字体不是「把字形画成别的样子」，而是**把真字的 glyph 换到另一个码位上**。woff2 的 `cmap` 表里，glyph 名直接写着真字的 Unicode：

```
乱码字 U+269A2  ->  glyph 名 uni5F02  ->  真字「异」(U+5F02)
```

所以解码不需要图像识别，也不需要猜，读表就行：

```python
cmap = TTFont(io.BytesIO(raw)).getBestCmap()
for cp, glyph_name in cmap.items():
    m = re.match(r"uni([0-9A-Fa-f]{4,6})", glyph_name)
    if m:
        mp[cp] = chr(int(m.group(1), 16))
```

实测每章的 cmap 都是 924 条映射、`uniXXXX` 命名率 100%。更关键的是**同一码位在不同章会映射到不同真字**：收集到的 22,783 个码位里有 7,547 个（33%）存在这种冲突，例如 U+2001E 在一章是「为」、另一章是「找」。所以字体必须逐章保存、逐章解码，套别的章的映射表会大面积出错。

解码后统计未映射的辅助平面字符：为 0 表示所有乱码字都已还原；有残留通常是 `findFont` 失败（控制台会打印 `字体未取到`）或字体 glyph 命名不规范。

## 已知限制

- 只适用于「glyph 名带真字」的混淆方式。若站点改成「字形变形但码位正常」或把字渲染成图片，这套方案失效（图片字需要像素模板匹配，是另一条技术路线）
- 分页假设是 `/catalog/N` 路径式；若站点用 `?page=N`，脚本会在第 2 页判定「无新章节」提前停止，需要改 `p` 的 URL 拼接
- 目录页数提示读不到、且书超过 50 页时，可能被兜底上限截断（把 `HARD_CAP` 调大即可）
- 依赖浏览器环境：必须在目标站页面内运行，跨域与登录态由浏览器现有会话承担
- 正文容器默认 `div.reader-content` / `article`，换站需确认选择器
- 需要较新的 Chrome / Edge（依赖 `fetch`、`DOMParser`、`Blob`），老内核浏览器不支持
- 一次抓取会触发多次文件下载，被拦时只落地第一个包，需在浏览器里允许该站点多文件下载

## 免责声明

本项目仅用于**技术学习与研究**，演示浏览器端抓取、webfont cmap 解析等通用技术。作者仅出于学习目的开发，不对使用者的具体用途作任何背书。

使用者应自行确认目标站的 `robots.txt`、服务条款及所在地版权法规，并对自己的使用行为负责。请勿用于批量转载、二次分发或商业用途。作者不对使用本工具产生的任何后果承担责任。

## License

[MIT](LICENSE)