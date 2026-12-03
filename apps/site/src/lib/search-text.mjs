/**
 * 站内搜索索引的纯文本。
 *
 * 围栏代码不整段进入索引：只留下 API 名、作用域包名和包管理器命令。
 * 行内代码、注释句子和字符串字面量仍去掉，避免索引被源码撑满。
 */

const FENCE = /```[\w-]*\r?\n([\s\S]*?)```/g
const PACKAGE_NAME = /@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*/g
const DOTTED_IDENTIFIER = /\b[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+\b/g
const COMMAND = /^(npm|pnpm|yarn|bun|deno)\s+\S.*$/
const FILE_EXTENSION = /^(ts|tsx|js|jsx|mjs|cjs|json|md|mdx|sh|yml|yaml|css)$/

/**
 * 从一段源码里抽出可检索的名字和命令，不保留注释与字面量句子。
 * 每条信号保持原样（命令可以含空格），调用方不要再按空格拆开。
 */
export function codeSignals(source) {
  /** @type {string[]} */
  const found = []
  const seen = new Set()
  const add = (value) => {
    const text = value.trim().replace(/\s+/g, " ")
    if (text.length === 0 || seen.has(text)) return
    seen.add(text)
    found.push(text)
  }

  for (const match of source.matchAll(PACKAGE_NAME)) add(match[0])
  for (const match of source.matchAll(DOTTED_IDENTIFIER)) {
    const parts = match[0].split(".")
    const last = parts[parts.length - 1] ?? ""
    if (FILE_EXTENSION.test(last)) continue
    add(match[0])
  }
  for (const line of source.split("\n")) {
    const trimmed = line.trim()
    if (COMMAND.test(trimmed)) add(trimmed)
  }
  return found
}

/**
 * 粗略去 Markdown，保留可搜索文本。
 * 正文仍截到 12000 字；代码信号附在后面，不占用这段额度。
 */
export function plainText(markdown) {
  // 同一页的信号只留一次。示例里反复出现的 Effect.runSync 若按次数累加，
  // 会把定义该 API 的那一页挤出 ⌘K 前三。
  const signals = new Set()
  const prose = markdown
    .replace(FENCE, (_, source) => {
      for (const signal of codeSignals(source)) signals.add(signal)
      return " "
    })
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^---[\s\S]*?---/, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^[>\-*+]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    // 上限 12000 字：⌘K 与无后端时的浏览器检索共用这份索引。
    // 早先的 4000 字会让长文后半部分完全搜不到。索引是懒加载的，体积代价小于搜不到。
    .slice(0, 12000)

  if (signals.size === 0) return prose
  return `${prose} ${[...signals].join(" ")}`.replace(/\s+/g, " ").trim()
}
