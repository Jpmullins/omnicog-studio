/** A local sizing failure, detected before dispatching this model call. */
export class InputAllowanceError extends Error {
  constructor(readonly required: number, readonly configured: number) {
    super(`The source and instructions need a conservative input allowance of ${required}; the configured allowance is ${configured}. This estimate uses UTF-8 bytes plus a safety margin, not a tokenizer. Shorten the source or revise the agent's input allowance and team allocation before starting a new run.`)
    this.name = 'InputAllowanceError'
  }
}
