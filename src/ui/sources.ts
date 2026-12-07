import { sourceSchema } from '../shared/protocol.js'

const limit = 45_000

async function pdfText(file: File): Promise<string> {
  const [pdf, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), disableFontFace: true,
    enableXfa: false, useWasm: false, useSystemFonts: false,
  })
  try {
    const document = await task.promise
    if (document.numPages > 60) throw new Error('Select a PDF with 60 pages or fewer.')
    const pages: string[] = []
    let size = 0
    for (let index = 1; index <= document.numPages; index += 1) {
      const page = await document.getPage(index)
      const content = await page.getTextContent()
      const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('')
      size += text.length
      if (size > limit) throw new Error('This PDF contains too much text for one source.')
      if (text.trim()) pages.push('Page ' + index + '\n' + text.trim())
      page.cleanup()
    }
    if (!pages.length) throw new Error('This PDF has no extractable text. Supply a text version to use it as a source.')
    return pages.join('\n\n')
  } finally {
    await task.destroy()
  }
}

export async function readSource(file: File) {
  if (file.size > 12_000_000) throw new Error('Select a file smaller than 12 MB.')
  const extension = file.name.toLowerCase().split('.').pop()
  if (!extension || !['pdf', 'txt', 'md', 'csv'].includes(extension)) throw new Error('Choose a PDF, text, Markdown, or CSV file.')
  const text = extension === 'pdf' ? await pdfText(file) : await file.text()
  return sourceSchema.parse({ name: file.name, text })
}
