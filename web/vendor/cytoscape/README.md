# Cytoscape.js（vendored）

单文件 ESM 包，供插件前端 `import()` 使用；运行时零依赖、不联网。

## 版本

- `cytoscape` 3.34.4

## 为什么用它

图谱的平移/缩放/区域包围/点选别自己拿 SVG 手搓——2026-11-09 在这一块连栽四轮
（拖起来像一张图片、缩小后露出外层背景、区域框切到卡片、灵敏度反复调不对）。
用户的老程序 `feedback_mvp/.../course-map/graph.js` 用的就是 Cytoscape，
同样的数据在那边是顺的。

## 重建命令

```bash
cd /tmp && rm -rf cy-probe && mkdir cy-probe && cd cy-probe
npm init -y
npm install cytoscape@3
cat > entry.js <<'JS'
import cytoscape from 'cytoscape'
const cy = cytoscape?.default ?? cytoscape
export { cy as cytoscape }
export default cy
JS
esbuild entry.js --bundle --format=esm --minify --outfile=cytoscape.bundle.mjs
```

## License

MIT（见 cytoscape 仓库 LICENSE）。
