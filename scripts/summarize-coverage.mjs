import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const report = 'coverage/coverage-summary.json'
const metrics = ['statements', 'branches', 'functions', 'lines']
const coverage = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')).total : undefined

if (process.argv.includes('--require-full')) {
  for (const metric of metrics) {
    const result = coverage?.[metric]
    if (!(result?.total > 0 && result.covered === result.total && result.pct === 100)) {
      console.error(`Expected a complete 100% coverage report for ${metric}.`)
      process.exitCode = 1
    }
  }
} else if (coverage) {
  const rows = metrics.map((metric) => {
    const { covered, total, pct } = coverage[metric]
    return `| ${metric} | ${covered}/${total} | ${pct}% |`
  })
  const summary = ['## On-call Portal unit coverage', '', '| Metric | Covered | Coverage |', '| --- | --- | --- |', ...rows].join('\n')
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n')
}
