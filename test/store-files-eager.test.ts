import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  initChat,
  selectSession,
  sendMessage,
  useChatStore,
} from '../src/services/chat/store.js'
import { getDraft, useDrafts } from '../src/services/chat/drafts.js'
import { useUploads } from '../src/services/attachments.js'
import { setApiKey } from '../src/services/settings.js'
import * as db from '../src/services/chat/db.js'
import { userMessage } from './helpers.js'
import { startFakeStream } from './fakeStream.js'

const waitFor = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 400; i += 1) {
    if (check()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`等不到：${label}`)
}

/**
 * 发送后原件必须**立刻**读得到，不能等会话加密落盘。
 *
 * 消息是同步上屏的，`MessageFile` 挂载那一帧就去 IndexedDB 读原件；
 * IndexedDB 按事务创建顺序执行，如果写事务要等 `sealSession` 加密完才建，
 * 那一读必然扑空——表现就是"刚发出的图片显示成一张点了没反应的附件卡片"，
 * 切走会话再切回来（整棵树重挂、重读一次）才变回图片。
 *
 * 所以 `sendMessage` 里单独先落一次 files 表。这个测试去掉那一句就会红。
 */
test('发完消息，原件立刻可读（不等会话加密）', async () => {
  await db.saveSession({
    id: 'a',
    title: '带图的对话',
    createdAt: 1,
    updatedAt: 1,
    messages: [userMessage('你好', 'a-m1')],
  })
  await initChat()
  setApiKey('test-key')

  selectSession('a')
  await waitFor(() => Object.hasOwn(useChatStore.getState().sessionCache, 'a'), 'A 读进缓存')

  const image = new File(['png-bytes'], 'a.png', { type: 'image/png' })
  useDrafts.setState({
    drafts: new Map<string | null, ReturnType<typeof getDraft>>([
      ['a', { text: '看看这张图', attachments: [{ id: 'f1', file: image, isImage: true }] }],
    ]),
  })
  useUploads.setState({ tasks: { f1: { status: 'done', serverId: 'srv-1' } } })

  const stream = startFakeStream()
  try {
    sendMessage('a')
    // 只等"读一次"，不等会话保存完成
    const stored = await db.loadFile('f1')
    assert.ok(stored, '发送后原件必须已经读得到，否则界面会退化成点了没反应的附件卡片')
    assert.equal(stored.size, image.size)
  } finally {
    stream.begin('好的')
    stream.end()
    stream.restore()
  }
})
