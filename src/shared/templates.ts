import type { Definition, Run } from './protocol.js'

export const starterTemplates: Definition[] = [
  {
    version: 1, name: 'Research and verify', concurrency: 4,
    objective: 'Compare the available approaches, document the evidence, and produce a verified recommendation.',
    tasks: [
      { id: 'scout', title: 'Landscape research', role: 'worker', brief: 'Map the alternatives from provided evidence. Flag gaps and uncertainty instead of inventing sources.', dependsOn: [] },
      { id: 'analyst', title: 'Compare approaches', role: 'worker', brief: 'Evaluate alternatives and tradeoffs. Be explicit about assumptions.', dependsOn: [] },
      { id: 'writer', title: 'Compile the report', role: 'worker', brief: 'Synthesize the findings into a concise report with source references.', dependsOn: ['scout', 'analyst'] },
      { id: 'verifier', title: 'Verify the findings', role: 'verifier', brief: 'Verify the report against the available evidence. Call out unsupported claims.', dependsOn: ['scout', 'analyst', 'writer'] },
    ],
  },
  {
    version: 1, name: 'Code investigation', concurrency: 4,
    objective: 'Analyze the supplied code and propose a verified implementation plan.',
    tasks: [
      { id: 'investigate', title: 'Investigate the code', role: 'worker', brief: 'Identify the entry points, affected behavior, and source locations from the supplied code.', dependsOn: [] },
      { id: 'tests', title: 'Plan validation', role: 'worker', brief: 'Identify regression cases and acceptance criteria.', dependsOn: [] },
      { id: 'verify', title: 'Review the proposal', role: 'verifier', brief: 'Review the source evidence and propose a coherent implementation order.', dependsOn: ['investigate', 'tests'] },
    ],
  },
  {
    version: 1, name: 'Document synthesis', concurrency: 4,
    objective: 'Turn supplied material into a concise brief with traceable claims.',
    tasks: [
      { id: 'extract', title: 'Extract key facts', role: 'worker', brief: 'Extract decisions, facts, caveats, and source references.', dependsOn: [] },
      { id: 'draft', title: 'Draft the brief', role: 'worker', brief: 'Write a structured brief for the intended audience.', dependsOn: ['extract'] },
      { id: 'verify', title: 'Check against the source', role: 'verifier', brief: 'Check the brief against the provided material and resolve factual inconsistencies.', dependsOn: ['extract', 'draft'] },
    ],
  },
]

const sampleStart = '2026-11-29T15:10:00.000Z'
const at = (seconds: number) => new Date(Date.parse(sampleStart) + seconds * 1000).toISOString()

export const sample: Run = {
  id: 'sample', sample: true, mode: 'swarm', revision: 1, status: 'complete', createdAt: sampleStart,
  definition: {
    ...starterTemplates[0], name: 'Evaluate local model runtimes',
    objective: 'Compare Ollama and LM Studio for an offline development workflow.',
    tasks: starterTemplates[0].tasks.map((task, index) => ({ ...task, agent: ['Scout', 'Analyst', 'Writer', 'Verifier'][index] })),
  },
  tasks: {
    scout: {
      status: 'complete', attempt: 1, startedAt: at(5), endedAt: at(28),
      output: 'Ollama offers a command-line workflow and a local API. LM Studio provides a desktop model browser and local server.\n\nSources\n- https://docs.ollama.com/\n- https://lmstudio.ai/docs/',
    },
    analyst: {
      status: 'complete', attempt: 1, startedAt: at(7), endedAt: at(40),
      output: 'Compare both on one model and hardware profile. Track setup effort, time to first token, and memory pressure.',
    },
    writer: {
      status: 'complete', attempt: 1, startedAt: at(41), endedAt: at(68),
      output: 'Choose Ollama for a scriptable local service or LM Studio for a desktop-first workflow. Benchmark both with the same model before committing.',
    },
    verifier: {
      status: 'complete', attempt: 1, startedAt: at(69), endedAt: at(95), verified: true,
      output: 'The recommendation follows from the documented interfaces. Throughput and memory usage depend on hardware and model choice and need measurement.',
    },
  },
  messages: [
    { id: 1, at: at(0), from: 'you', to: 'coordinator', text: 'Compare Ollama and LM Studio for an offline development workflow. I want a recommendation I can verify.' },
    { id: 2, at: at(1), from: 'coordinator', to: 'you', text: 'I’ve recruited Scout and Analyst to work in parallel. Writer will collect their findings, and Verifier will check the claims against the sources before I report back.' },
    { id: 3, at: at(28), from: 'scout', to: 'writer', text: 'Found documentation for both runtimes. Ollama provides a CLI and API, while LM Studio offers a desktop workflow and local server.' },
    { id: 4, at: at(40), from: 'analyst', to: 'writer', text: 'Use the same model and hardware for a fair comparison. I added setup, latency, and memory as evaluation criteria.' },
    { id: 5, at: at(68), from: 'writer', to: 'verifier', text: 'The recommendation is ready for review. Performance claims are marked for benchmarking.' },
    { id: 6, at: at(95), from: 'verifier', to: 'coordinator', text: 'The recommendation is supported by the sources. I flagged hardware-specific claims that need measurement.' },
    { id: 7, at: at(96), from: 'coordinator', to: 'you', text: 'Use Ollama for a scriptable local service or LM Studio for a desktop-first workflow. The verifier confirmed the interface differences. Performance still needs a benchmark on your hardware.' },
  ],
}
