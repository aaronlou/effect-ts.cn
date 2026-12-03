/**
 * 搜索索引用的纯文本：围栏代码必须贡献 API 名和命令，不能把源码句子带进去。
 */
import assert from "node:assert/strict"
import { test } from "node:test"

import { plainText } from "../src/lib/search-text.mjs"

const sample = `
默认错误消息见下文。

\`\`\`ts
import { Schema } from "effect"

const Person = Schema.Struct({
  name: Schema.String,
})

Schema.decodeUnknownSync(Person)(null)
// throws: Expected object but received null from the sample payload
\`\`\`

\`\`\`sh
pnpm add effect
pnpm add @effect/opentelemetry
\`\`\`
`

test("围栏代码留下 API 名、包名和命令", () => {
  const text = plainText(sample)
  assert.match(text, /默认错误消息/)
  assert.match(text, /Schema\.decodeUnknownSync/)
  assert.match(text, /decodeUnknown/)
  assert.match(text, /pnpm add effect/)
  assert.match(text, /@effect\/opentelemetry/)
})

test("代码信号不挤掉正文的 12000 字额度", () => {
  const lines = Array.from({ length: 1200 }, (_, index) => `Api.method${index}()`)
  const marker = "尾部正文标记"
  const markdown = "```ts\n" + lines.join("\n") + "\n```\n" + marker + "字".repeat(11990)
  const text = plainText(markdown)
  assert.match(text, /Api\.method1199/)
  assert.match(text, /尾部正文标记/)
})

test("围栏代码不留下注释句子和字符串字面量", () => {
  const text = plainText(sample)
  assert.doesNotMatch(text, /received null from the sample payload/)
  assert.doesNotMatch(text, /import \{ Schema \}/)
})
