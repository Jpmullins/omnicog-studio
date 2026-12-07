import { StringDecoder } from 'node:string_decoder'

type OutputItem = {
  id?: string
  type?: string
  role?: string
  status?: string
  content?: { type?: string; text?: string }[]
}

type ResponseEvent = {
  type?: string
  sequence_number?: number
  item?: OutputItem
  response?: { status?: string; output?: OutputItem[] }
}

function assistantText(item?: OutputItem) {
  if (item?.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content) ||
    !item.content.every(part => part?.type === 'output_text' && typeof part.text === 'string')) return ''
  return item.content.map(part => part.text).join('').trim()
}

function frame(type: string, event: object) {
  return 'event: ' + type + '\ndata: ' + JSON.stringify(event) + '\n\n'
}

const frameEnd = /\r?\n\r?\n/
const maxFrame = 4_000_000

// Codex consumes output-item events. Some compatible servers publish the final
// assistant message only in response.completed, after tool exchanges.
export async function* completeCodexResponses(chunks: AsyncIterable<Uint8Array>) {
  const decoder = new StringDecoder('utf8')
  const added = new Set<string>()
  const delivered = new Map<string, string>()
  let buffer = ''

  function repair(block: string) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
    if (!data || data === '[DONE]') return
    let event: ResponseEvent
    try { event = JSON.parse(data) } catch { return }
    const itemId = event?.item?.id
    if (event?.type === 'response.output_item.added' && typeof itemId === 'string') added.add(itemId)
    if (event?.type === 'response.output_item.done' && typeof itemId === 'string') {
      const text = assistantText(event.item)
      if (text) delivered.set(itemId, text)
    }
    const output = event?.response?.output
    const sequence = event?.sequence_number
    if (event?.type !== 'response.completed' || event.response?.status !== 'completed' || !Array.isArray(output) ||
      sequence === undefined || !Number.isSafeInteger(sequence) || sequence < 0 ||
      output.some(item => typeof item?.type === 'string' && item.type.endsWith('_call'))) return
    let next = sequence
    let frames = ''
    for (const [output_index, item] of output.entries()) {
      const text = assistantText(item)
      if (!text || item.status !== 'completed' || typeof item.id !== 'string' || !item.id || delivered.has(item.id) ||
        [...delivered.values()].includes(text)) continue
      if (!added.has(item.id)) {
        const type = 'response.output_item.added'
        frames += frame(type, { type, sequence_number: next++, output_index, item: { ...item, content: [], status: 'in_progress' } })
      }
      const type = 'response.output_item.done'
      frames += frame(type, { type, sequence_number: next++, output_index, item })
      delivered.set(item.id, text)
    }
    if (frames) return frames + frame(event.type, { ...event, sequence_number: next })
  }

  for await (const chunk of chunks) {
    buffer += decoder.write(chunk)
    let end = frameEnd.exec(buffer)
    while (end) {
      if (end.index > maxFrame) throw new Error('The model response event exceeded the size limit.')
      const block = buffer.slice(0, end.index)
      const length = end.index + end[0].length
      yield repair(block) ?? buffer.slice(0, length)
      buffer = buffer.slice(length)
      end = frameEnd.exec(buffer)
    }
    if (buffer.length > maxFrame) throw new Error('The model response event exceeded the size limit.')
  }
  buffer += decoder.end()
  if (buffer) yield buffer
}
