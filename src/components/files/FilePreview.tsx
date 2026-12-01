import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { saveImage } from '../../services/recentPhotos.js'
import { IconCloseFill14, IconCropOutline16, IconDownloadOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { useFilePreview } from './filePreviewState.js'
import styles from './FilePreview.module.css'

/**
 * 全屏图片预览：点击遮罩、右上角关闭按钮或按 Esc 关闭。
 *
 * 底部两个动作：草稿附件可以就地裁剪；任何一张图都能存进系统相册。
 * 不再显示文件名——点开是为了看图，名字对用户没有信息量，也挡住了图片下缘。
 */
export const FilePreview = () => {
  const t = useTranslate()
  const url = useFilePreview((state) => state.url)
  const name = useFilePreview((state) => state.name)
  const onCrop = useFilePreview((state) => state.onCrop)
  const close = useFilePreview((state) => state.close)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!url) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [url, close])

  if (!url) {
    return null
  }

  const save = async () => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      // 预览地址已经是 blob:/data:，直接读回来当原件用（不必再多存一份 blob 到状态里）
      const blob = await (await fetch(url)).blob()
      await saveImage(blob, name)
      showToast({ key: 'imageSaved' })
    } catch {
      showToast({ key: 'imageSaveFailed' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      onClick={close}
    >
      <img className={styles.image} src={url} alt={name} onClick={(event) => event.stopPropagation()} />
      <button
        type="button"
        className={`${styles.button} ${styles.close}`}
        aria-label={t('close')}
        onClick={(event) => {
          event.stopPropagation()
          close()
        }}
      >
        <IconCloseFill14 />
      </button>
      <div className={styles.actions} onClick={(event) => event.stopPropagation()}>
        {onCrop ? (
          <button
            type="button"
            className={styles.pill}
            onClick={() => {
              onCrop()
            }}
          >
            <IconCropOutline16 />
            {t('cropTitle')}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.pill}
          aria-label={t('imageSaveToGallery')}
          disabled={saving}
          onClick={() => void save()}
        >
          <IconDownloadOutline16 />
          {t('imageSaveToGallery')}
        </button>
      </div>
    </div>
  )
}
