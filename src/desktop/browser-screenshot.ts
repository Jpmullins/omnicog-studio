import { app, nativeImage } from 'electron'
import type { BrowserWindow, NativeImage, Rectangle, WebContentsView } from 'electron'

type WindowCapture = { window: Rectangle; clip: Rectangle }

function equalBounds(a: Rectangle, b: Rectangle) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

async function readWindowFrame({ window, clip }: WindowCapture): Promise<string> {
  let stream: MediaStream | undefined
  let finished = false
  let timer: ReturnType<typeof setTimeout> | undefined
  async function capture() {
    const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    if (finished) {
      for (const track of media.getTracks()) track.stop()
      throw new Error('Browser capture timed out.')
    }
    stream = media
    const video = document.createElement('video')
    video.muted = true
    video.srcObject = stream
    await video.play()
    if (!video.videoWidth || !video.videoHeight) throw new Error('Could not read the browser frame.')
    const scaleX = video.videoWidth / window.width
    const scaleY = video.videoHeight / window.height
    const canvas = document.createElement('canvas')
    canvas.width = Math.round((clip.x + clip.width) * scaleX) - Math.round(clip.x * scaleX)
    canvas.height = Math.round((clip.y + clip.height) * scaleY) - Math.round(clip.y * scaleY)
    const context = canvas.getContext('2d')
    if (!context || !canvas.width || !canvas.height) throw new Error('Could not create the browser image.')
    context.drawImage(video, Math.round(clip.x * scaleX), Math.round(clip.y * scaleY),
      canvas.width, canvas.height, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  }
  try {
    return await Promise.race([capture(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Browser capture timed out.')), 5000)
    })])
  } finally {
    finished = true
    clearTimeout(timer)
    for (const track of stream?.getTracks() ?? []) track.stop()
  }
}

async function captureVisibleView(window: BrowserWindow, view: WebContentsView): Promise<NativeImage> {
  if (!window.isVisible() || window.isMinimized() || !window.contentView.children.includes(view)) {
    throw new Error('Open the browser tab before saving a screenshot.')
  }
  const outer = window.getBounds()
  const inner = window.getContentBounds()
  const bounds = view.getBounds()
  const clip = { ...bounds, x: inner.x - outer.x + bounds.x, y: inner.y - outer.y + bounds.y }
  if (!clip.width || !clip.height || clip.x < 0 || clip.y < 0 ||
    clip.x + clip.width > outer.width || clip.y + clip.height > outer.height) {
    throw new Error('The browser tab must be visible inside the workspace.')
  }
  const contents = window.webContents
  const frame = contents.mainFrame
  const session = contents.session
  const source = { id: window.getMediaSourceId(), name: 'Merocosm', thumbnail: nativeImage.createEmpty(), display_id: '' }
  let granted = false
  session.setDisplayMediaRequestHandler((request, respond) => {
    if (granted || request.frame !== frame || !request.userGesture || !request.videoRequested || request.audioRequested ||
      window.isDestroyed() || !window.contentView.children.includes(view)) return respond(null)
    granted = true
    respond({ video: source })
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const code = '(' + readWindowFrame.toString() + ')(' + JSON.stringify({ window: outer, clip }) + ')'
    const data: string = await Promise.race([contents.executeJavaScriptInIsolatedWorld(1044, [{ code }], true),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Browser capture timed out.')), 7000) })])
    if (window.isDestroyed() || !window.contentView.children.includes(view) ||
      !equalBounds(outer, window.getBounds()) || !equalBounds(inner, window.getContentBounds()) || !equalBounds(bounds, view.getBounds())) {
      throw new Error('The browser panel moved during capture. Save the screenshot again.')
    }
    return nativeImage.createFromDataURL(data)
  } finally {
    clearTimeout(timer)
    session.setDisplayMediaRequestHandler(null)
  }
}

export function captureBrowserImage(window: BrowserWindow, view: WebContentsView): Promise<NativeImage> {
  const ozone = app.commandLine.getSwitchValue('ozone-platform')
  const x11 = process.platform === 'linux' && process.env.DISPLAY &&
    (ozone === 'x11' || (!ozone && !process.env.WAYLAND_DISPLAY && process.env.XDG_SESSION_TYPE !== 'wayland'))
  // Capture pixels from our X11 window when compositor readback uses software rendering.
  return x11 && app.getGPUFeatureStatus().gpu_compositing?.endsWith('_software')
    ? captureVisibleView(window, view)
    : view.webContents.capturePage()
}
