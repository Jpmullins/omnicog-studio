import { useEffect, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { Clock3, Pause, Play, Radio } from 'lucide-react'
import { activityVolume } from '../shared/replay-activity.js'
import type { ActivityBucket, ReplayActivity } from '../shared/replay-activity.js'

export type ReplayPosition = {
  cursor: number | null
  seek: (time: number | null) => void
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const datedClock = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const number = new Intl.NumberFormat()

export function useReplayJump(seek: ReplayPosition['seek']) {
  const [revision, setRevision] = useState(0)
  return { revision, jump: (time: number) => { setRevision(current => current + 1); seek(time) } }
}

function activitySummary({ posts, states, attention, evidence, deliverables }: ActivityBucket) {
  return [posts && number.format(posts) + (posts === 1 ? ' post' : ' posts'),
    states && number.format(states) + (states === 1 ? ' state change' : ' state changes'),
    attention && number.format(attention) + (attention === 1 ? ' attention event' : ' attention events'),
    evidence && number.format(evidence) + ' evidence captured', deliverables && 'Verified result published'].filter(Boolean).join(' · ')
}

export function ReplayTransport({ activity, position: { cursor, seek }, revision = 0, live, stale, showMode, compact }: {
  activity: ReplayActivity
  position: ReplayPosition
  revision?: number
  live: boolean
  stale?: boolean
  showMode?: boolean
  compact?: boolean
}) {
  const { begin, end, buckets, stops, peak } = activity
  const [playback, setPlayback] = useState<number>()
  const [hover, setHover] = useState<number>()
  const playing = playback === revision && cursor !== null && cursor < end
  const current = cursor === null ? end : Math.min(end, Math.max(begin, cursor))
  const hasHistory = end > begin
  const time = new Date(current)
  const crossesDates = new Date(begin).toDateString() !== new Date(end).toDateString()

  useEffect(() => {
    if (!playing || cursor === null) return
    const next = Math.min(end, Math.max(begin, cursor) + Math.max(400, (end - begin) / 160))
    const timer = setTimeout(() => {
      if (next === end) setPlayback(undefined)
      seek(next)
    }, 90)
    return () => clearTimeout(timer)
  }, [begin, cursor, end, playing, seek])

  function scrub(value: number | null) {
    setPlayback(undefined)
    seek(value)
  }

  function plotPosition(event: PointerEvent<HTMLDivElement>) {
    const { width, left } = event.currentTarget.getBoundingClientRect()
    const fraction = width > 0 ? Math.max(0, Math.min(1, (event.clientX - left) / width)) : 0
    return { index: Math.min(buckets.length - 1, Math.floor(fraction * buckets.length)), time: Math.round(begin + fraction * (end - begin)) }
  }

  const progress = hasHistory ? (current - begin) / (end - begin) * 100 : 100
  const currentBucket = buckets[Math.min(buckets.length - 1, Math.floor(progress / 100 * buckets.length))]
  const currentSummary = activitySummary(currentBucket)
  const bucket = hover === undefined ? undefined : buckets[hover]
  const tooltip = bucket ? activitySummary(bucket) : ''

  return <div className="observation-transport">
    <button className="icon-button" aria-label={playing ? 'Pause replay' : 'Play swarm replay'} disabled={!hasHistory} onClick={() => {
      if (!playing && (cursor === null || cursor >= end)) seek(begin)
      setPlayback(playing ? undefined : revision)
    }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
    {!compact && <Clock3 size={15} />}
    <div className="replay-track" style={{ '--replay-position': progress + '%' } as CSSProperties}>
      {hasHistory && peak > 0 && <div className="replay-plot" aria-hidden="true"
        onPointerMove={event => setHover(plotPosition(event).index)} onPointerLeave={() => setHover(undefined)}
        onPointerDown={event => {
          if (event.button !== 0) return
          const { index, time } = plotPosition(event)
          scrub(buckets[index].lastAt ?? time)
        }}>
        {buckets.map((item, index) => {
          const volume = activityVolume(item)
          const height = Math.log1p(volume) / Math.log1p(peak) * 100
          const postHeight = volume ? item.posts / volume * 100 : 0
          return <span className={'replay-bin' + (hover === index ? ' is-hovered' : '')} key={index}
            data-posts={item.posts} data-states={item.states} data-attention={item.attention}>
            {volume > 0 && <span className={'replay-bar' + (item.attention ? ' has-attention' : '')} style={{
              height: height + '%', '--replay-post-height': postHeight + '%',
            } as CSSProperties} />}
            {(item.evidence > 0 || item.deliverables > 0) && <i className={item.deliverables ? 'published' : ''} />}
          </span>
        })}
        <span className="replay-playhead" />
        {bucket?.lastAt !== undefined && tooltip && <span className="replay-plot-tooltip"
          style={{ '--replay-tooltip-position': ((hover! + .5) / buckets.length * 100) + '%' } as CSSProperties}>
          <strong>{clock.format(bucket.lastAt)}</strong><span>{tooltip}</span>
        </span>}
      </div>}
      <input type="range" aria-label="Swarm replay time" aria-valuetext={[datedClock.format(time), currentSummary].filter(Boolean).join(' · ')} min={begin} max={end} step="any"
        aria-description="Use the arrow keys to move between recorded activity. Home and End jump to the start and end."
        value={current} disabled={!hasHistory} onChange={event => scrub(Number(event.target.value))}
        onKeyDown={event => {
          if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) {
            event.preventDefault()
            const forward = event.key === 'ArrowUp' || event.key === 'ArrowRight'
            scrub(forward ? stops.find(at => at > current) ?? end : stops.findLast(at => at < current) ?? begin)
          }
        }} />
    </div>
    <time className="observation-time" dateTime={time.toISOString()} title={datedClock.format(time)}>
      {(crossesDates && !compact ? datedClock : clock).format(time)}
    </time>
    {showMode && cursor !== null && <span className="observation-status replay-label">Replay</span>}
    <button className={'observation-live-button ' + (!stale && live && cursor === null ? 'is-live' : '')} onClick={() => scrub(null)}>
      <Radio size={14} />{live ? 'Live' : 'Latest'}
    </button>
  </div>
}

export function ReplayMessageTime({ at, author, current, jump }: { at: number; author: string; current: boolean; jump: (at: number) => void }) {
  return <button type="button" className="replay-post-time" aria-label={'Replay post from ' + author + ' at ' + datedClock.format(at)}
    title={'Replay at ' + datedClock.format(at)} aria-current={current ? 'time' : undefined} onClick={() => jump(at)}>
    <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
  </button>
}

export function ReplayNotice({ cursor, seek, live }: ReplayPosition & { live: boolean }) {
  if (cursor === null) return null
  return <div className="view-replay-control">
    <span>Replay · {datedClock.format(cursor)}</span>
    <button className="quiet" onClick={() => seek(null)}>Return to {live ? 'live' : 'latest'}</button>
  </div>
}
