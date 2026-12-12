"""通用解码：把浏览器抓下来的 bundle JSON 批量解码成可读 TXT。

- 自动读取每个数据包里的书名/作者（不再写死），按书名分文件输出。
- 支持一次解码多本书：只要下载目录里有不同的 bundle，就各出一个 TXT。
- 断点续抓、分批包都会按章号自动去重合并。

用法：
  python decode_bundles.py                       # 解码下载目录所有 bundle_*.json
  python decode_bundles.py --pattern bundle_xxx_*.json   # 只解码某一本
  python decode_bundles.py --out 我的命名.txt      # 指定输出名（单本时）
  python decode_bundles.py --dir D:\\some\\dir      # 指定数据包目录
"""
import argparse, base64, glob, io, json, os, re, sys

try:
    from fontTools.ttLib import TTFont
except ImportError:
    sys.exit("需要 fonttools： python -m pip install fonttools")

DOWNLOADS = os.path.join(os.path.expanduser("~"), "Downloads")


def safe_filename(name):
    """去掉文件名里的非法字符"""
    return re.sub(r'[\\/:*?"<>|]', "_", name).strip() or "小说全集"


def build_map(b64):
    raw = base64.b64decode(b64)
    font = TTFont(io.BytesIO(raw))
    cmap = font.getBestCmap() or {}
    mp = {}
    for cp, g in cmap.items():
        m = re.match(r"uni([0-9A-Fa-f]{4,6})", g or "")
        if m:
            mp[cp] = chr(int(m.group(1), 16))
    return mp


def decode_chapter(c, missing):
    """解码单章正文，返回 (标题行, 正文)"""
    font = c.get("font")
    text = c.get("text", "")
    if font and font.get("b64"):
        mp = build_map(font["b64"])
        decoded = []
        for ch in text:
            cp = ord(ch)
            if cp in mp:
                decoded.append(mp[cp])
            else:
                if 0x10000 <= cp <= 0x10FFFF:
                    missing.add(ch)
                decoded.append(ch)
        text = "".join(decoded)

    no = c.get("no", 0)
    title = re.sub(r"^第?\d+章\s*", "", c.get("title", "")).strip()
    if not title or title in ("开始阅读", "目录"):
        title = ""
    head = f"第{no}章 {title}".strip()

    body = text.strip()
    # 正文开头常重复章节标题（如 "第2章 李家李木田..."），去掉重复部分
    m = re.match(r"^第?\d+章\s*", body)
    if m:
        rest = body[m.end():]
        body = (rest[len(title):].lstrip() if title and rest.startswith(title)
                else rest.lstrip())
    elif title and body.startswith(title):
        body = body[len(title):].lstrip()
    return head, body


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None, help="输出文件名（仅解码一本书时有效）")
    ap.add_argument("--dir", default=DOWNLOADS, help="数据包所在目录")
    ap.add_argument("--pattern", default="bundle_*.json", help="数据包文件名通配")
    args = ap.parse_args()

    files = sorted(glob.glob(os.path.join(args.dir, args.pattern)))
    if not files:
        sys.exit("没找到数据包，请确认目录和文件名（默认 bundle_*.json）")

    # 按 slug / 书名分组，支持一次解码多本书
    books = {}
    for fp in files:
        try:
            d = json.load(open(fp, encoding="utf-8"))
        except Exception as e:
            print("跳过损坏文件", fp, e)
            continue
        key = d.get("slug") or d.get("book") or "unknown"
        g = books.setdefault(key, {
            "book": d.get("book") or key,
            "author": d.get("author") or "",
            "chapters": {},
        })
        for c in d.get("chapters", []):
            g["chapters"][c.get("no", 0)] = c  # 章号去重
        print(f"读取 {os.path.basename(fp)} -> 《{g['book']}》 {len(d.get('chapters', []))}章")

    for key, g in books.items():
        chapters = g["chapters"]
        missing = set()
        chunks = []
        for no in sorted(chapters):
            head, body = decode_chapter(chapters[no], missing)
            chunks.append(head + "\n\n" + body + "\n\n")

        outname = args.out if (args.out and len(books) == 1) else safe_filename(g["book"]) + "全集.txt"
        outpath = os.path.join(os.getcwd(), outname)

        header = g["book"] + "\n"
        if g["author"]:
            header += "作者：" + g["author"] + "\n"
        out = header + "\n" + "\n".join(chunks)

        with open(outpath, "w", encoding="utf-8") as f:
            f.write(out)

        status = (f"警告：{len(missing)} 个乱码字无映射（如 {''.join(list(missing)[:20])}）"
                  if missing else "所有乱码字均已映射")
        print(f"\n=== 《{g['book']}》 ===")
        print(status)
        print(f"已输出 {outpath}，共 {len(chapters)} 章，{len(out)} 字符")
        if chunks:
            print("正文预览：\n" + "\n".join(chunks[0].split("\n")[:3]))


if __name__ == "__main__":
    main()
