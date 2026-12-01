import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachmentView, isImageAttachment } from '../src/components/files/attachmentView.js'

/**
 * 这一组钉的是"一条附件该渲染成什么"。
 *
 * 出问题的那一版判据是一行 `if (image && url !== null)`：`url` 在读之前是 `undefined`，
 * `undefined !== null` 成立，于是"还在读"被当成"有图"；而真读不到原件时又整块掉到文件卡片，
 * 图片变成一张点了没反应的附件卡片。四种结果必须各归各位。
 */

test('图片原件读到了 → 缩略图', () => {
  assert.equal(attachmentView({ image: true, status: 'ready' }), 'image')
})

test('图片还在读 → 占位，不是文件卡片也不是空盒子', () => {
  assert.equal(attachmentView({ image: true, status: 'loading' }), 'loading')
})

test('图片读不到原件 → 专门的 missing，不能退化成文件卡片', () => {
  assert.equal(attachmentView({ image: true, status: 'missing' }), 'missing')
})

test('不是图片 → 文件卡片，跟原件状态无关', () => {
  for (const status of ['loading', 'ready', 'missing'] as const) {
    assert.equal(attachmentView({ image: false, status }), 'file')
  }
})

test('类型以记录里的 isImage 为准，名字丢了后缀也算图片', () => {
  assert.equal(isImageAttachment({ isImage: true, name: 'photo-1733000000000' }), true)
})

test('老数据没有 isImage 时才退回按扩展名认', () => {
  assert.equal(isImageAttachment({ name: 'photo-1733000000000.jpg' }), true)
  assert.equal(isImageAttachment({ name: 'notes.txt' }), false)
  assert.equal(isImageAttachment({ name: 'no-extension' }), false)
})
