// 相机取景重做的真机断言（dev-2 的 G2 证据）。
//
// 验四件事：
//   1. 取景窗只占屏幕中上（不压到按钮区），控制区在它下方；
//   2. 底栏是 [补光][快门][翻转]，快门水平居中；
//   3. 快门上方有缩放滑杆，且能读到摄像头自身的 zoom 能力（读到说明走硬件缩放）；
//   4. （配合外部切后台）回到前台后画面还在推进，不是一张死帧。
//
// 用法（先 adb forward tcp:9444 localabstract:webview_devtools_remote_<pid>）：
//   CDP_HOST=127.0.0.1:9444 node tools/probe/99p-camera.mjs --phase layout
//   ... 外部把应用切后台、等几秒、切回前台 ...
//   CDP_HOST=127.0.0.1:9444 node tools/probe/99p-camera.mjs --phase resume-check

const host = process.env.CDP_HOST || '127.0.0.1:9444'
const phase = (process.argv.find((arg) => arg.startsWith('--phase'))?.split('=')[1]) ??
  (process.argv.includes('--phase') ? process.argv[process.argv.indexOf('--phase') + 1] : 'layout')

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
    await sleep(100)
  }
  throw new Error(`等不到：${label}`)
}

const results = []
const add = (name, pass, detail) => results.push({ name, pass, detail })

const finish = (payload) => {
  console.log(JSON.stringify({ ...payload, results }, null, 2))
  const failed = results.filter((r) => !r.pass)
  ws.close()
  if (failed.length > 0) {
    console.error(`\n✖ ${failed.length} 条不通过：${failed.map((r) => r.name).join('、')}`)
    process.exitCode = 1
  } else {
    console.log('\n✔ 全部通过')
  }
}

if (phase === 'layout') {
  // 相机没开就先打开：附件面板 → 拍照
  const opened = await evaluate(`(() => {
    const video = document.querySelector('video')
    if (video) return true
    const attach = [...document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === '添加附件',
    )
    if (attach) attach.click()
    return false
  })()`)
  if (!opened) {
    await sleep(400)
    const tapped = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '拍照')
      if (button) button.click()
      return Boolean(button)
    })()`)
    if (!tapped) {
      throw new Error('附件面板里没找到「拍照」')
    }
  }
  await waitUntil(`Boolean(document.querySelector('video'))`, '相机打开')
  await waitUntil(
    `document.querySelector('button[aria-label="拍照"]')?.getAttribute('aria-disabled') !== 'true'`,
    '取流完成、快门可用',
    15000,
  )
  await sleep(400)

  const metrics = await evaluate(`(() => {
    const rect = (el) => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), bottom: Math.round(b.bottom), right: Math.round(b.right) }
    }
    const find = (label) => document.querySelector('[aria-label="' + label + '"]')
    const video = document.querySelector('video')
    const preview = video?.parentElement
    const slider = document.querySelector('[role="slider"]')
    const track = video?.srcObject?.getVideoTracks?.()[0]
    const caps = track?.getCapabilities?.() ?? {}
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      preview: rect(preview),
      video: rect(video),
      torch: rect(find('手电筒')),
      shutter: rect(find('拍照')),
      flip: rect(find('切换摄像头')),
      close: rect(find('关闭相机')),
      slider: rect(slider),
      sliderRange: slider
        ? {
            min: slider.getAttribute('aria-valuemin'),
            max: slider.getAttribute('aria-valuemax'),
            value: slider.getAttribute('aria-valuenow'),
            label: slider.getAttribute('aria-label'),
          }
        : null,
      zoomCaps: caps.zoom ?? null,
      currentTime: video?.currentTime ?? -1,
      readyState: video?.readyState ?? -1,
    }
  })()`)

  const centerX = metrics.viewport.w / 2
  const previewRatio = metrics.preview ? metrics.preview.h / metrics.viewport.h : 0
  add(
    '取景窗只占上段（70%–85%）',
    previewRatio >= 0.7 && previewRatio <= 0.85,
    `${Math.round(previewRatio * 100)}%（${metrics.preview?.h} / ${metrics.viewport.h}）`,
  )
  // 控制区里不该有大片空白：取景窗底到滑杆顶之间只放倍率那一行（26px = 6 间距 + 16 字 + 4 间距）
  add(
    '控制区顶部只有倍率行（≤30px）',
    Boolean(metrics.preview && metrics.slider) &&
      metrics.slider.y - metrics.preview.bottom >= 0 &&
      metrics.slider.y - metrics.preview.bottom <= 30,
    `取景窗底 ${metrics.preview?.bottom}，滑杆顶 ${metrics.slider?.y}`,
  )
  add(
    '控制区在取景窗下方，不压画面',
    Boolean(metrics.preview && metrics.shutter && metrics.shutter.y >= metrics.preview.bottom),
    `取景窗底 ${metrics.preview?.bottom}，快门顶 ${metrics.shutter?.y}`,
  )
  add(
    '快门水平居中（±1px）',
    Boolean(metrics.shutter) && Math.abs(metrics.shutter.x + metrics.shutter.w / 2 - centerX) <= 1,
    `快门中心 ${metrics.shutter ? Math.round(metrics.shutter.x + metrics.shutter.w / 2) : '?'}，视口中心 ${centerX}`,
  )
  add(
    '翻转在右下',
    Boolean(metrics.flip) && metrics.flip.x > centerX && metrics.flip.y >= (metrics.shutter?.y ?? 0) - 4,
    `x=${metrics.flip?.x} y=${metrics.flip?.y}`,
  )
  add(
    '补光在左下（不支持时留空位）',
    !metrics.torch || (metrics.torch.x < centerX && metrics.torch.y >= (metrics.shutter?.y ?? 0) - 4),
    metrics.torch ? `x=${metrics.torch.x} y=${metrics.torch.y}` : '这台设备没报手电筒能力，留的是占位',
  )
  add(
    '补光与快门间距 ≈ 1cm（51–54px）',
    !metrics.torch ||
      (metrics.shutter.x - metrics.torch.right >= 51 && metrics.shutter.x - metrics.torch.right <= 54),
    metrics.torch ? `${metrics.shutter.x - metrics.torch.right}px（1cm = 51.2px）` : '没有补光按钮',
  )
  add(
    '翻转与快门间距 ≈ 1cm（51–54px）',
    Boolean(metrics.flip && metrics.shutter) &&
      metrics.flip.x - metrics.shutter.right >= 51 &&
      metrics.flip.x - metrics.shutter.right <= 54,
    `${metrics.flip?.x - metrics.shutter?.right}px`,
  )
  add(
    '缩放滑杆水平居中（±1px）',
    Boolean(metrics.slider) && Math.abs(metrics.slider.x + metrics.slider.w / 2 - centerX) <= 1,
    `轨道中心 ${metrics.slider ? Math.round(metrics.slider.x + metrics.slider.w / 2) : '?'}，视口中心 ${centerX}`,
  )
  add(
    '缩放滑杆在快门上方',
    Boolean(metrics.slider) && Boolean(metrics.shutter) && metrics.slider.bottom <= metrics.shutter.y,
    `滑杆底 ${metrics.slider?.bottom}，快门顶 ${metrics.shutter?.y}`,
  )
  add(
    '滑杆范围合法',
    Boolean(metrics.sliderRange) &&
      Number(metrics.sliderRange.max) > Number(metrics.sliderRange.min) &&
      Number(metrics.sliderRange.value) >= Number(metrics.sliderRange.min) &&
      Number(metrics.sliderRange.value) <= Number(metrics.sliderRange.max),
    JSON.stringify(metrics.sliderRange),
  )
  add(
    '关闭键在取景窗左上',
    Boolean(metrics.close) && Boolean(metrics.preview) &&
      metrics.close.y >= metrics.preview.y &&
      metrics.close.y < metrics.preview.bottom,
    `关闭 x=${metrics.close?.x} y=${metrics.close?.y}`,
  )

  await evaluate(`(() => {
    const video = document.querySelector('video')
    window.__camProbe = { currentTime: video?.currentTime ?? -1, at: Date.now() }
    return true
  })()`)

  finish({ phase, metrics, zoomPath: metrics.zoomCaps ? '硬件 zoom' : '软件缩放兜底' })
} else {
  const sample = `(() => {
    const video = document.querySelector('video')
    const base = {
      exists: Boolean(video),
      currentTime: video?.currentTime ?? -1,
      readyState: video?.readyState ?? -1,
    }
    if (!video || !video.requestVideoFrameCallback) {
      return Promise.resolve({ ...base, frames: -1 })
    }
    // 数真实到达的帧：画面内容静止（对着白墙）时像素不动是正常的，
    // 但"帧还在到达"才是流活着的证据。死帧时这里会是 0。
    return new Promise((resolve) => {
      let frames = 0
      const deadline = performance.now() + 900
      const step = () => {
        if (performance.now() > deadline) {
          resolve({ ...base, frames })
          return
        }
        video.requestVideoFrameCallback(() => {
          frames += 1
          step()
        })
      }
      step()
    })
  })()`

  const before = await evaluate(sample)
  await sleep(900)
  const after = await evaluate(sample)

  add(
    '回到前台相机界面还在',
    after.exists,
    after.exists ? 'video 还在' : 'video 不见了',
  )
  add(
    '画面在推进（不是死帧）',
    after.currentTime > before.currentTime + 0.2,
    `${before.currentTime.toFixed(2)} → ${after.currentTime.toFixed(2)}（readyState ${after.readyState}）`,
  )
  // currentTime 推进不等于有画面：解码时钟会走，画面却可能是冻住的那一帧。
  add(
    '帧还在到达（0.9 秒内计数）',
    after.frames > 10,
    `0.9 秒内 ${before.frames} / ${after.frames} 帧`,
  )
  finish({ phase, before, after })
}
