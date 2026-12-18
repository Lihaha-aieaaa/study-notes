# CodeMirror 6（vendored）

单文件 ESM 包，供插件前端 `import()` 使用；运行时零依赖、不联网。

## 版本

- `@codemirror/commands` ^6.11.1
- `@codemirror/lang-markdown` ^6.5.2
- `@codemirror/state` ^6.7.6
- `@codemirror/view` ^6.43.15
- `codemirror` ^6.0.2

## 重建命令

```bash
cd /tmp && rm -rf cm-probe && mkdir cm-probe && cd cm-probe
npm init -y
npm install codemirror@6 @codemirror/state @codemirror/lang-markdown @codemirror/view @codemirror/commands
cat > entry.js <<'JS'
export { EditorView, basicSetup } from 'codemirror'
export { EditorState } from '@codemirror/state'
export { markdown } from '@codemirror/lang-markdown'
export { keymap } from '@codemirror/view'
JS
esbuild entry.js --bundle --format=esm --minify --outfile=codemirror.bundle.mjs
```

## License

CodeMirror 系列包均为 MIT，见各包 LICENSE。
