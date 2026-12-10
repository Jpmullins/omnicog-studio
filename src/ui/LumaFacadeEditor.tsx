import { useCallback, useMemo, useState } from 'react'
import { architectureModules, facadeSlots } from "@merocosm/worlds/shared/luma-architecture-kit"
import type { ArchitectureModuleId, FacadeModuleReplacement, ModularFacadeId } from "@merocosm/worlds/shared/luma-architecture-kit"
import { facadeFinishIds, facadeFinishes } from "@merocosm/worlds/shared/luma-facade-finishes"
import type { FacadeFinish } from "@merocosm/worlds/shared/luma-facade-finishes"
import { galleryEntries } from "@merocosm/worlds/shared/luma-gallery"
import { LumaAssetPreview } from "@merocosm/worlds/ui/LumaAssetPreview"
import { Modal } from "@merocosm/worlds/ui/Modal"
import { loadModularFacadePreview } from "@merocosm/worlds/ui/organization-place-models"

const defaultModules: readonly FacadeModuleReplacement[] = []
const matches = (a: FacadeModuleReplacement, b: FacadeModuleReplacement) => a.column === b.column && a.level === b.level

export function LumaFacadeEditor({ name, asset, saved = defaultModules, savedFinish = 'original', disabled, close, save }: {
  name: string
  asset: ModularFacadeId
  saved?: readonly FacadeModuleReplacement[]
  savedFinish?: FacadeFinish
  disabled: boolean
  close: () => void
  save: (modules: FacadeModuleReplacement[], finish: FacadeFinish) => Promise<boolean>
}) {
  const entry = galleryEntries.find(item => item.group === 'building' && item.id === asset)!
  const slots = useMemo(() => facadeSlots(asset), [asset])
  const [original] = useState(saved)
  const [originalFinish] = useState(savedFinish)
  const [draft, setDraft] = useState<readonly FacadeModuleReplacement[]>(saved)
  const [finish, setFinish] = useState(savedFinish)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const changed = finish !== originalFinish || JSON.stringify(draft) !== JSON.stringify(original)
  const stale = originalFinish !== savedFinish || JSON.stringify(original) !== JSON.stringify(saved)
  const loadFigure = useCallback(() => loadModularFacadePreview(asset, { facadeModules: draft, facadeFinish: finish }), [asset, draft, finish])
  const colors = facadeFinishes[finish].colors

  function change(slot: FacadeModuleReplacement, choice: ArchitectureModuleId) {
    const other = draft.filter(item => !matches(item, slot))
    if (choice !== slot.asset) other.push({ column: slot.column, level: slot.level, asset: choice })
    setDraft(slots.flatMap(slot => other.find(item => matches(item, slot)) ?? []))
    setFailed(false)
  }

  async function saveDraft() {
    if (!changed || stale || saving || disabled) return
    setSaving(true)
    setFailed(false)
    try { if (!await save([...draft], finish)) setFailed(true) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }

  return <Modal title={'Customize facade · ' + name} close={() => { if (!saving) close() }} wide>
    <div className="luma-facade-editor">
      <section className="luma-facade-view" aria-label="Facade preview">
        <LumaAssetPreview entry={entry} loadFigure={loadFigure} preserveView />
      </section>
      <section className="luma-facade-options" aria-label="Facade options">
        <fieldset disabled={saving || stale || disabled}>
          <legend>Materials</legend>
          <label>Facade finish
            <select value={finish} onChange={event => { setFinish(event.currentTarget.value as FacadeFinish); setFailed(false) }}>
              {facadeFinishIds.map(id => <option key={id} value={id}>{facadeFinishes[id].name}</option>)}
            </select>
          </label>
          {colors && <div className="luma-facade-swatches" aria-hidden="true">
            {Object.values(colors).map(color => <span key={color} style={{ backgroundColor: color }} />)}
          </div>}
        </fieldset>
        {[...new Set(slots.map(slot => slot.column))].map(column => <fieldset key={column} disabled={saving || stale}>
          <legend>Bay {column + 1}</legend>
          {slots.filter(slot => slot.column === column).map(slot => {
            const label = slot.level === 'roof' ? 'Roof' : slot.level === 0 ? 'Ground floor' : `Floor ${slot.level + 1}`
            return <label key={slot.level}>{label}
              <select aria-label={`Bay ${column + 1} ${label.toLowerCase()}`}
                value={draft.find(item => matches(item, slot))?.asset ?? slot.asset}
                onChange={event => change(slot, event.currentTarget.value as ArchitectureModuleId)}>
                {slot.choices.map(id => <option key={id} value={id}>{architectureModules[id].name}</option>)}
              </select>
            </label>
          })}
        </fieldset>)}
      </section>
    </div>
    <footer className="luma-facade-actions">
      <button type="button" className="quiet" disabled={(!draft.length && finish === 'original') || saving || stale || disabled}
        onClick={() => { setDraft(defaultModules); setFinish('original'); setFailed(false) }}>Reset to preset</button>
      <button type="button" className="quiet" disabled={saving} onClick={close}>Cancel</button>
      <button type="button" className="primary" disabled={!changed || saving || stale || disabled} onClick={() => void saveDraft()}>Save facade</button>
      {stale && <p className="error" role="alert">The saved facade changed. Reopen the editor to use the latest version.</p>}
      {!stale && failed && <p className="error" role="alert">The facade could not be saved. You can retry or cancel.</p>}
    </footer>
  </Modal>
}
