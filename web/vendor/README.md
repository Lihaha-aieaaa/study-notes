# web/vendor — 第三方渲染库的离线副本

这个目录里的东西**不是我们写的**，是 `web/render.js` 的两个依赖，整包拷进来是为了满足两件事：

1. **离线**：笔记页面不允许从 CDN 拉库（断网就白屏，也不该让用户的笔记内容经过第三方域名）。
2. **可复现**：不需要 `npm install` 就能跑 `node --test`。

## 里面有什么

| 文件 | 来源 | 版本 | 许可证 |
|---|---|---|---|
| `markdown-it.esm.min.mjs` | `markdown-it` 的 `dist/browser/markdown-it.esm.min.mjs` | 15.0.3 | MIT（`markdown-it.LICENSE.txt`） |
| `katex.min.mjs` | `katex` 的 `dist/katex.mjs`，用 esbuild 压成 ESM | 0.19.1 | MIT（`katex.LICENSE.txt`） |
| `katex.min.css` | `katex` 的 `dist/katex.min.css` | 0.19.1 | MIT |
| `fonts/*.woff2` | `katex` 的 `dist/fonts/*.woff2`（20 个，296 KB） | 0.19.1 | MIT（字体随 KaTeX 一并发售） |

两个 `.mjs` 都是**纯 ESM**，没有 `require(`、`process.`、`__dirname`、`module.exports`，
所以浏览器 `<script type="module">` 和 Node 都能直接 `import`。

## 怎么用

```js
import { renderMarkdown } from './render.js'
element.innerHTML = renderMarkdown(note.body)
```

`renderMarkdown` 只返回 HTML 字符串，**不会**自己注入样式。要让公式真的好看，挂载页面必须引一次 CSS：

```html
<link rel="stylesheet" href="vendor/katex.min.css">
```

不引 CSS 的后果是「结构对、字形错」：MathML 还在，屏幕阅读器和复制是对的，
但浏览器会用回退字体画公式。`katex.min.css` 里的字体路径是相对路径（`fonts/…`），
所以 CSS 必须留在本目录，字体子目录也不能改名。

## 怎么更新（别手改这三个文件）

```sh
cd /tmp && rm -rf vendor-refresh && mkdir vendor-refresh && cd vendor-refresh
npm pack markdown-it@15.0.3 katex@0.19.1
mkdir mi kx && tar xzf markdown-it-15.0.3.tgz -C mi && tar xzf katex-0.19.1.tgz -C kx

PLUGIN=<仓库>/plugins/study-notes
cp mi/package/dist/browser/markdown-it.esm.min.mjs "$PLUGIN/web/vendor/"
cp mi/package/LICENSE "$PLUGIN/web/vendor/markdown-it.LICENSE.txt"

npx esbuild kx/package/dist/katex.mjs --minify --format=esm \
  --outfile="$PLUGIN/web/vendor/katex.min.mjs"
cp kx/package/dist/katex.min.css "$PLUGIN/web/vendor/"
cp kx/package/dist/fonts/*.woff2 "$PLUGIN/web/vendor/fonts/"
cp kx/package/LICENSE "$PLUGIN/web/vendor/katex.LICENSE.txt"
```

`katex` 官方只发 UMD 的 `katex.min.js`，没有压缩好的 ESM，所以上面那步 esbuild 不是可选的美化，
而是把它变成能在浏览器里 `import` 的模块。升级后必须重跑 `node --test`：夹具里那 15 条公式
和 `data-error="latex"` 的行为都绑在当前版本的解析结果上。

## 别做的事

- 不要在这个目录里放我们自己写的代码。能进这里的只有**原样拷来的第三方产物**。
- 不要在 `render.js` 里从网络地址 import（`test/render.test.js` 有一条守卫会红）。
- 不要把 `katex.min.css` 改名或挪走，字体相对路径会断。
