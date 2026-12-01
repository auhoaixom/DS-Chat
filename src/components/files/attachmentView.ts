import { getFileViewType, isImage } from '../../services/attachments.js'

/** 原件读取状态：还在读 / 读到了 / 库里确实没有这一份 */
export type FileViewStatus = 'loading' | 'ready' | 'missing'

/** 一条附件最终该渲染成什么 */
export type AttachmentKind = 'loading' | 'image' | 'missing' | 'file'

/**
 * 附件的渲染判据：**类型和原件分开判**。
 *
 * 早先这里是一行 `if (image && url !== null)`，两个毛病：
 * - `url` 在还没读到的时候是 `undefined`，`undefined !== null` 成立，于是"还在读"被当成"有图"，
 *   首帧渲染出一个 120×120 的空盒子；
 * - 读不到原件时整块掉到文件卡片，一张图变成"附件卡片"，点了没有任何反应。
 *
 * 现在三态各走各的：读的时候给占位，读到了给缩略图，确实没有给"原件不在"的占位。
 *
 * `image` 由调用方按权威字段给（`FileAttachment.isImage`），不要在这里按扩展名再猜一次。
 */
export const attachmentView = ({
  image,
  status,
}: {
  image: boolean
  status: FileViewStatus
}): AttachmentKind => {
  if (!image) {
    return 'file'
  }
  if (status === 'ready') {
    return 'image'
  }
  return status === 'missing' ? 'missing' : 'loading'
}

/**
 * 判断一条附件是不是图片：优先用记录里的 `isImage`（导入时沿用的权威字段），
 * 只有老数据没有这个字段时才退回按扩展名认。
 */
export const isImageAttachment = (file: { isImage?: boolean; name: string }): boolean =>
  typeof file.isImage === 'boolean' ? file.isImage : isImage(getFileViewType(file.name))
