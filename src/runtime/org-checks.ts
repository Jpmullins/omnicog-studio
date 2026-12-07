import semver from 'semver'
import { z } from 'zod'
import { evaluateWptHandoff, wptHandoffCheck } from '../bench/wpt-verification.js'
import { contentHash, hashJson } from '../kernel/canonical.js'
import { npmNodeRange, npmPackageName, npmPackageVersion } from '../kernel/events.js'
import type { EvidenceReceipt } from '../kernel/events.js'
import { identifier } from '../kernel/spec.js'
import type { ArtifactPin } from '../kernel/spec.js'
import { readDataset } from '../shared/dataset.js'
import { junitCheck, readJUnit, readSarif, sarifCheck } from './org-report-checks.js'

const wholeNumber = z.string().max(40).regex(/^-?(0|[1-9][0-9]*)$/)
export const csvTotalCheck = z.strictObject({
  id: identifier,
  kind: z.literal('csv-integer-total'),
  column: z.string().trim().min(1).max(120),
  expected: wholeNumber,
})
const npmNodeEngineCheck = z.strictObject({
  id: identifier,
  kind: z.literal('npm-node-engine-range'),
  packageName: npmPackageName,
  packageVersion: npmPackageVersion.refine(version => semver.valid(version) !== null, 'Expected an exact package version.'),
  expectedRange: npmNodeRange.refine(range => semver.validRange(range) !== null, 'Expected a valid Node.js version range.'),
})
const npmManifest = z.object({ name: npmPackageName, version: npmPackageVersion, engines: z.object({ node: z.unknown().optional() }).nullish() })
export const organizationCheck = z.discriminatedUnion('kind', [csvTotalCheck, junitCheck, sarifCheck, npmNodeEngineCheck, wptHandoffCheck])
export type OrganizationCheck = z.infer<typeof organizationCheck>

export function evaluateInput(artifact: ArtifactPin, text: string, checks: readonly OrganizationCheck[]) {
  if (!checks.length) return []
  if (contentHash(text) !== artifact.sha256) throw new Error('The file does not match the pinned artifact digest.')
  let csv: ReturnType<typeof readDataset> | undefined
  let junit: ReturnType<typeof readJUnit> | undefined
  let sarif: ReturnType<typeof readSarif> | undefined
  let manifest: z.infer<typeof npmManifest> | undefined
  return checks.map(check => {
    if (check.kind === 'wpt-handoff-citation') return evaluateWptHandoff(artifact, text, check)
    if (check.kind === 'junit-tests') {
      const counts = junit ??= readJUnit(text)
      const receipt: EvidenceReceipt = { id: check.id, kind: 'test', artifactHash: artifact.sha256,
        sourceHash: hashJson({ check, counts, artifact: artifact.sha256, implementation: 'junit-tests/1' }),
        finding: counts.failed > check.maximumFailed ? 'contradicts' : counts.executed < check.minimumExecuted ? 'inconclusive' : 'supports',
        summary: 'Counted ' + counts.executed + ' executed tests, ' + counts.failed + ' failures, and ' + counts.skipped + ' skipped tests.',
      }
      return { receipt, observation: { predicate: check.kind, policy: { minimumExecuted: check.minimumExecuted, maximumFailed: check.maximumFailed },
        counts: { executed: counts.executed, failed: counts.failed, skipped: counts.skipped } } }
    }
    if (check.kind === 'sarif-findings') {
      const counts = sarif ??= readSarif(text)
      const receipt: EvidenceReceipt = { id: check.id, kind: 'computation', artifactHash: artifact.sha256,
        sourceHash: hashJson({ check, counts, artifact: artifact.sha256, implementation: 'sarif-findings/1' }),
        finding: counts.failedInvocations ? 'inconclusive'
          : counts.errors > check.maximumErrors || counts.warnings > check.maximumWarnings ? 'contradicts' : 'supports',
        summary: 'Counted ' + counts.errors + ' errors and ' + counts.warnings + ' warnings in ' + counts.runs + ' tool runs with '
          + counts.failedInvocations + ' failed invocations.',
      }
      return { receipt, observation: { predicate: check.kind, policy: { maximumErrors: check.maximumErrors, maximumWarnings: check.maximumWarnings },
        counts: { runs: counts.runs, errors: counts.errors, warnings: counts.warnings } } }
    }
    if (check.kind === 'npm-node-engine-range') {
      const { name, version, engines } = manifest ??= npmManifest.parse(JSON.parse(text))
      if (name !== check.packageName || version !== check.packageVersion) throw new Error('The manifest does not match the checked package and release.')
      const parsed = npmNodeRange.safeParse(engines?.node)
      const nodeRange = parsed.success && semver.validRange(parsed.data) !== null ? parsed.data : null
      const observation = { predicate: check.kind, packageName: name, packageVersion: version, nodeRange }
      const receipt: EvidenceReceipt = { id: check.id, kind: 'document', artifactHash: artifact.sha256,
        sourceHash: hashJson({ check, observation, artifact: artifact.sha256, implementation: 'npm-node-engine-range/1' }),
        finding: nodeRange === null ? 'inconclusive' : nodeRange === check.expectedRange ? 'supports' : 'contradicts',
        summary: nodeRange === null ? 'The pinned npm release has no valid explicit Node.js engine range.'
          : 'The pinned npm release declares Node.js engine range ' + nodeRange + '.',
      }
      return { receipt, observation }
    }
    const dataset = csv ??= readDataset({ name: 'Organization input', text })
    const column = dataset.columns.indexOf(check.column)
    if (column < 0) throw new Error('The verification column is missing from the artifact.')
    const total = dataset.rows.reduce((sum, row) => {
      const value = wholeNumber.safeParse(row[column].trim())
      if (!value.success) throw new Error('The verification column contains a value outside the integer format.')
      return sum + BigInt(value.data)
    }, 0n).toString()
    const matches = BigInt(total) === BigInt(check.expected)
    const receipt: EvidenceReceipt = { id: check.id, kind: 'computation', artifactHash: artifact.sha256,
      sourceHash: hashJson({ check, total, artifact: artifact.sha256, implementation: 'csv-integer-total/1' }),
      finding: matches ? 'supports' : 'contradicts',
      summary: 'Recomputed the total for column ' + check.column + ' across ' + dataset.rows.length + ' rows. Expected '
        + check.expected + ' and obtained ' + total + '.',
    }
    return { receipt, observation: { predicate: check.kind, column: check.column, value: total } }
  })
}

export function checkInput(artifact: ArtifactPin, text: string, checks: readonly OrganizationCheck[]): EvidenceReceipt[] {
  return evaluateInput(artifact, text, checks).map(result => result.receipt)
}
