import { useMemo } from 'react'
import { analyzeGame } from "@omnicog/core/shared/institution-analysis"
import type { FiniteGame } from "@omnicog/core/shared/institution-analysis"

const example: FiniteGame = { players: ['team', 'partner'], strategies: [['collaborate', 'withhold'], ['collaborate', 'withhold']], payoffs: [[[3, 3], [0, 5]], [[5, 0], [1, 1]]] }
export function StrategicModelEditor({ value, change }: { value?: FiniteGame; change: (value: FiniteGame | undefined) => void }) {
  const result = useMemo(() => { try { return value && { report: analyzeGame(value) } } catch (cause) { return { error: (cause as Error).message } } }, [value])
  function strategy(player: number, index: number, name: string) { if (value) { const next = structuredClone(value); next.strategies[player][index] = name; change(next) } }
  function add(player: number) { if (!value) return; const next = structuredClone(value); let index = next.strategies[player].length + 1; while (next.strategies[player].includes('choice-' + index)) index++; next.strategies[player].push('choice-' + index); if (player === 0) next.payoffs.push(next.strategies[1].map(() => [0, 0])); else next.payoffs.forEach(row => row.push([0, 0])); change(next) }
  function remove(player: number, index: number) { if (!value) return; const next = structuredClone(value); next.strategies[player].splice(index, 1); if (player === 0) next.payoffs.splice(index, 1); else next.payoffs.forEach(row => row.splice(index, 1)); change(next) }
  return <details><summary>Strategic incentives and collaboration</summary>
    <p>Compare two participants’ choices and incentives. Utilities are your assumptions, not measured agent preferences. Higher utility means a more desirable outcome for that participant.</p>
    <label><input type="checkbox" checked={!!value} onChange={event => change(event.target.checked ? structuredClone(example) : undefined)} /> Configure a two-participant game here</label>
    {value && <>
      <p>Identifiers use lowercase letters, digits, dots, underscores or hyphens. Save the component to retain your model.</p>
      {value.players.map((name, player) => <fieldset key={player}><legend>Participant {player + 1}</legend>
        <label>Participant {player + 1} identifier<input required maxLength={96} value={name} onChange={event => { const next = structuredClone(value); next.players[player] = event.target.value; change(next) }} /></label>
        {value.strategies[player].map((name, index) => <div className="organization-actions" key={index}><label>Participant {player + 1} choice {index + 1}<input required maxLength={96} value={name} onChange={event => strategy(player, index, event.target.value)} /></label><button type="button" className="quiet" disabled={value.strategies[player].length <= 1} onClick={() => remove(player, index)}>Remove choice {index + 1} from participant {player + 1}</button></div>)}
        <button type="button" className="quiet" disabled={value.strategies[player].length >= 32} onClick={() => add(player)}>Add choice for participant {player + 1}</button>
      </fieldset>)}
      <div style={{ overflowX: 'auto' }}><table><caption>Payoffs for each combination of choices</caption><thead><tr><th scope="col">{value.players[0]} / {value.players[1]}</th>{value.strategies[1].map((name, index) => <th scope="col" key={index}>{name || 'Unnamed choice'}</th>)}</tr></thead><tbody>{value.strategies[0].map((name, row) => <tr key={row}><th scope="row">{name || 'Unnamed choice'}</th>{value.strategies[1].map((columnName, column) => <td key={column}>{[0, 1].map(player => <label key={player}>{value.players[player]} utility<input type="number" step="any" required aria-label={value.players[player] + ' utility for ' + name + ' and ' + columnName} value={value.payoffs[row][column][player]} onChange={event => { const next = structuredClone(value); next.payoffs[row][column][player] = Number(event.target.value); change(next) }} /></label>)}</td>)}</tr>)}</tbody></table></div>
      {result?.error && <p role="alert">{result.error}</p>}
      {result?.report && <div role="status"><p>{result.report.pureNashEquilibria.length ? 'Stable pure-choice combinations: ' + result.report.pureNashEquilibria.map(item => item.strategies.join(' / ') + ' (utilities ' + item.payoff.join(', ') + ')').join('; ') : 'No pure-choice Nash equilibrium in this model. This does not mean no mixed equilibrium or no winning strategy.'}</p>
        {result.report.strictlyDominant.map((choices, player) => <p key={player}>{value.players[player]}: {choices.length ? 'strictly dominant choices: ' + choices.join(', ') : 'no strictly dominant choice'}.</p>)}
        {result.report.pureMaximin.map((choices, player) => <p key={player}>{value.players[player]} best guaranteed utility from a pure choice: {choices.map(choice => choice.strategy + ' → ' + choice.minimumPayoff).join('; ')}.</p>)}
        <p>{result.report.zeroSum ? 'These payoffs sum to zero in every outcome.' : 'These payoffs allow shared gains or losses.'} This analysis does not enforce incentives during agent execution.</p>
      </div>}
    </>}
  </details>
}
