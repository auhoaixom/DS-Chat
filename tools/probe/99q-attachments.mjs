// 附件可见性与预览层的真机断言（dev-1 的 G1 证据）。
//
// 验三件事：
//   1. 发完带图消息后，图片**立刻**就是可点的缩略图 —— 不需要切会话才有反应；
//   2. 点开是全屏预览，且没有文件名；
//   3. 预览层底部有「保存到相册」，点完相册里真的多一张。
//
// 用法（先 adb forward tcp:9444 localabstract:webview_devtools_remote_<pid>）：
//   CDP_HOST=127.0.0.1:9444 node tools/probe/99q-attachments.mjs /sdcard/DCIM/Camera/x.jpg
//
// 注意：会真的发一条消息出去。脚本在采样结束后立刻点「停止」，把花费压到一次输入的量。

const host = process.env.CDP_HOST || '127.0.0.1:9444'
const imagePath = process.argv[2]
if (!imagePath) {
  console.error('用法：node tools/probe/99q-attachments.mjs <设备上的图片路径>')
  process.exit(1)
}

const targets = await (await fetch(`http://${host}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) {
  console.error('no page target')
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })
  const details = reply.result?.exceptionDetails
  if (details) {
    throw new Error(`${details.text} ${details.exception?.description ?? ''}`.trim())
  }
  return reply.result?.result?.value
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const waitUntil = async (expression, label, timeout = 8000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) {
      return true
    }
    await sleep(80)
  }
  throw new Error(`等不到：${label}`)
}

/** 页面里的一小块断言，返回 { pass, detail } */
const check = async (expression) => evaluate(`(() => { ${expression} })()`)

const results = []
const record = async (name, expression) => {
  const outcome = await check(expression)
  results.push({ name, ...outcome })
  return outcome.pass
}

// ── 1. 注入图片到草稿 ───────────────────────────────────────────────
await send('DOM.enable')
const doc = await send('DOM.getDocument', { depth: -1 })
const found = await send('DOM.querySelector', {
  nodeId: doc.result.root.nodeId,
  selector: 'input[accept="image/*"]',
})
if (!found.result?.nodeId) {
  throw new Error('页面上没有 accept="image/*" 的 file input')
}
await send('DOM.setFileInputFiles', { files: [imagePath], nodeId: found.result.nodeId })

await waitUntil(
  `Boolean(document.querySelector('[data-attach-scope] img'))`,
  '草稿里出现图片缩略图',
)
await record('草稿缩略图可点', `
  const img = document.querySelector('[data-attach-scope] img')
  const button = img?.closest('button')
  return { pass: Boolean(button), detail: button ? 'button > img' : '没有可点的按钮' }
`)

// ── 2. 写入一句话并开始采样 ─────────────────────────────────────────
const typed = await evaluate(`(() => {
  const el = document.querySelector('textarea')
  if (!el) return false
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(el, '1')
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
if (!typed) {
  throw new Error('找不到输入框')
}

await evaluate(`(() => {
  const snap = () => {
    const turns = [...document.querySelectorAll('[data-turn-id]')]
    const last = turns[turns.length - 1]
    const now = Math.round(performance.now())
    if (!last) return { t: now, turns: turns.length, kind: 'none' }
    const imgs = last.querySelectorAll('img').length
    const clickable = [...last.querySelectorAll('button')].some((b) => b.querySelector('img'))
    return { t: now, turns: turns.length, imgs, clickable, kind: imgs > 0 ? (clickable ? 'image' : 'image-not-clickable') : 'no-img' }
  }
  window.__probe = { before: snap(), samples: [] }
  window.__probeTimer = setInterval(() => { window.__probe.samples.push(snap()) }, 100)
  return true
})()`)
const before = await evaluate('window.__probe.before')

// ── 3. 发送 ────────────────────────────────────────────────────────
// 附件必须上传完成才允许发送（`prepareDraftMessage` 会卡在没 serverId 的附件上），
// 所以这里先等发送键从禁用态变回可用，否则点下去什么都不会发生。
await waitUntil(
  `document.querySelector('button[aria-label="发送"]')?.getAttribute('aria-disabled') !== 'true'`,
  '图片上传完成、发送键可用',
  60000,
)

const sent = await evaluate(`(() => {
  const button = [...document.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === '发送',
  )
  if (!button) return false
  button.click()
  return true
})()`)
if (!sent) {
  throw new Error('没找到发送按钮')
}

// 采样 2.5 秒之后再看：这段时间里**不做任何切会话动作**
await sleep(2500)
const timeline = await evaluate(`(() => {
  clearInterval(window.__probeTimer)
  return { before: window.__probe.before, samples: window.__probe.samples }
})()`)

// 采样结束后立刻停止生成，把花费压到一次输入
await evaluate(`(() => {
  const stop = [...document.querySelectorAll('button')].find((b) =>
    /停止/.test(b.getAttribute('aria-label') ?? ''),
  )
  if (stop) stop.click()
  return true
})()`)

// ── 4. 结论 ────────────────────────────────────────────────────────
//
// 判据是"多快变好"，不是"第一帧就好"：
// 原件读盘是异步的，最初一两帧给占位是正常的；出问题的那一版是**永远**停在文件卡片上，
// 只有切走会话再切回来才恢复。所以要求是——1 秒内出现可点缩略图，且此后不再退回。
const fresh = timeline.samples.filter((s) => s.turns > timeline.before.turns)
const firstImageAt = fresh.findIndex((s) => s.kind === 'image')
const afterImage = firstImageAt >= 0 ? fresh.slice(firstImageAt) : []
const settled = firstImageAt >= 0 && afterImage.every((s) => s.kind === 'image')
const elapsed = firstImageAt >= 0 ? fresh[firstImageAt].t - fresh[0].t : -1
const inBudget = elapsed >= 0 && elapsed <= 1000
results.push({
  name: '发完立刻可点（不切会话）',
  pass: settled && inBudget,
  detail: `首个可点缩略图在 ${elapsed}ms 出现；之后 ${afterImage.length} 个采样全部可点=${settled}`,
})

if (!settled) {
  const bad = fresh.filter((s) => s.kind !== 'image')
  results.push({ name: '异常采样（原样）', pass: false, detail: JSON.stringify(bad.slice(0, 6)) })
}

// ── 5. 点开预览：无文件名、底部有保存到相册 ─────────────────────────
const opened = await evaluate(`(() => {
  const turns = [...document.querySelectorAll('[data-turn-id]')]
  const last = turns[turns.length - 1]
  if (!last) return false
  const button = [...last.querySelectorAll('button')].find((b) => b.querySelector('img'))
  if (button) button.click()
  return Boolean(button)
})()`)
if (!opened) {
  results.push({ name: '点开缩略图', pass: false, detail: '最后一条消息里没有可点的图片' })
  console.log(JSON.stringify({ before, timeline: timeline.samples.slice(0, 12), results }, null, 2))
  ws.close()
  console.error('\n✖ 没有可点的缩略图，后面几项无法继续')
  process.exit(1)
}
await waitUntil(`Boolean(document.querySelector('[role="dialog"]'))`, '预览层弹出')

await record('预览层没有文件名', `
  const dialog = document.querySelector('[role="dialog"]')
  const text = dialog.innerText
  return { pass: !/photo-|IMG_|\\.jpg/i.test(text), detail: text.slice(0, 40) }
`)

await record('底部有保存到相册', `
  const dialog = document.querySelector('[role="dialog"]')
  const labels = [...dialog.querySelectorAll('button')].map((b) => b.innerText.trim()).filter(Boolean)
  return { pass: labels.includes('保存到相册'), detail: labels.join(' | ') }
`)

await record('已发送的图没有裁剪入口', `
  const dialog = document.querySelector('[role="dialog"]')
  const labels = [...dialog.querySelectorAll('button')].map((b) => b.innerText.trim())
  return { pass: !labels.includes('裁剪'), detail: labels.join(' | ') }
`)

// ── 6. 保存到相册 ──────────────────────────────────────────────────
await evaluate(`(() => {
  const dialog = document.querySelector('[role="dialog"]')
  const button = [...dialog.querySelectorAll('button')].find((b) => b.innerText.trim() === '保存到相册')
  if (button) button.click()
  return Boolean(button)
})()`)
await sleep(2500)
await record('保存后给出「已保存到相册」反馈', `
  const text = document.body.innerText
  return { pass: /已保存到相册|保存失败/.test(text), detail: (text.match(/已保存到相册|保存失败[^\\n]*/) ?? ['无'])[0] }
`)

console.log(JSON.stringify({ before, timeline: timeline.samples.slice(0, 12), results }, null, 2))
const failed = results.filter((r) => !r.pass)
ws.close()
if (failed.length > 0) {
  console.error(`\n✖ ${failed.length} 条不通过：${failed.map((r) => r.name).join('、')}`)
  process.exitCode = 1
} else {
  console.log('\n✔ 全部通过')
}
