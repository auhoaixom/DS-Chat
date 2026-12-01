import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureRect } from '../src/services/cameraStream.js'

/**
 * 抓帧矩形：拍到的必须是**取景窗里看到的那一块**。
 *
 * 预览用 `object-fit: cover`，抓帧原来画的是整帧，于是照片比看到的多——
 * 取景窗越小差得越多（全屏时已经差一截，收到中上之后能差到四分之一）。
 * 这里按 cover 的规则把可见区域算出来，再叠上软件缩放。
 */

const contains = (rect: { sx: number; sy: number; sw: number; sh: number }, w: number, h: number) =>
  rect.sx >= 0 && rect.sy >= 0 && rect.sx + rect.sw <= w && rect.sy + rect.sh <= h

test('竖帧 + 竖取景窗：按宽铺满，上下各裁掉一截', () => {
  const rect = captureRect({
    videoWidth: 1080,
    videoHeight: 1920,
    viewWidth: 360,
    viewHeight: 477,
  })
  assert.equal(rect.sw, 1080, '宽度铺满，左右不裁')
  assert.ok(rect.sh < 1920, '高度必须被裁掉')
  assert.equal(rect.sx, 0)
  assert.ok(contains(rect, 1080, 1920))
})

test('横帧 + 竖取景窗：按高铺满，左右各裁掉一截', () => {
  const rect = captureRect({
    videoWidth: 1920,
    videoHeight: 1080,
    viewWidth: 360,
    viewHeight: 477,
  })
  assert.equal(rect.sh, 1080, '高度铺满，上下不裁')
  assert.ok(rect.sw < 1920, '宽度必须被裁掉')
  assert.ok(contains(rect, 1920, 1080))
})

test('取景窗与画面同比例时一像素都不裁', () => {
  const rect = captureRect({
    videoWidth: 1080,
    videoHeight: 1920,
    viewWidth: 360,
    viewHeight: 640,
  })
  assert.deepEqual(rect, { sx: 0, sy: 0, sw: 1080, sh: 1920 })
})

test('软件缩放 2×：源矩形缩到一半，且仍然居中', () => {
  const base = captureRect({ videoWidth: 1080, videoHeight: 1920, viewWidth: 360, viewHeight: 477 })
  const zoomed = captureRect({
    videoWidth: 1080,
    videoHeight: 1920,
    viewWidth: 360,
    viewHeight: 477,
    zoom: 2,
  })
  assert.ok(zoomed.sw < base.sw && zoomed.sh < base.sh, '放大后可见的源区域必须变小')
  assert.ok(Math.abs(zoomed.sw - base.sw / 2) <= 1, `宽度应接近一半，实际 ${zoomed.sw}`)
  const baseCenterX = base.sx + base.sw / 2
  const zoomedCenterX = zoomed.sx + zoomed.sw / 2
  assert.ok(Math.abs(baseCenterX - zoomedCenterX) <= 1, '中心不能偏')
  assert.ok(contains(zoomed, 1080, 1920))
})

test('缩放不越界：5× 也仍然落在整帧里', () => {
  const rect = captureRect({
    videoWidth: 1080,
    videoHeight: 1920,
    viewWidth: 360,
    viewHeight: 477,
    zoom: 5,
  })
  assert.ok(rect.sw >= 1 && rect.sh >= 1)
  assert.ok(contains(rect, 1080, 1920), JSON.stringify(rect))
})

test('倍率小于 1 时按 1 处理，不会把画面缩出黑边', () => {
  const rect = captureRect({
    videoWidth: 1080,
    videoHeight: 1920,
    viewWidth: 360,
    viewHeight: 477,
    zoom: 0.5,
  })
  assert.deepEqual(
    rect,
    captureRect({ videoWidth: 1080, videoHeight: 1920, viewWidth: 360, viewHeight: 477 }),
  )
})

test('帧还没就绪（宽高为 0）时返回空矩形', () => {
  assert.deepEqual(captureRect({ videoWidth: 0, videoHeight: 0, viewWidth: 360, viewHeight: 477 }), {
    sx: 0,
    sy: 0,
    sw: 0,
    sh: 0,
  })
})
