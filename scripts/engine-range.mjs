// The oldest GoCommerce engine this connector works with.
//
// package.json names it in `gocommerce.engine`, as ">=MAJOR.MINOR.PATCH" —
// the first engine release with every route and field this version reads.
// npm ignores the field; it is there for the people and checks that pair a
// connector with an engine: the live suite's release run, and a storefront
// deploy that must not ship a connector the live engine is too old for.
//
//   node scripts/engine-range.mjs            # prints the range
//   node scripts/engine-range.mjs v1.2.351   # exits 1 when that engine is too old
//
// Only ">=" is accepted. A connector that stopped working with a newer
// engine is a bug to fix in a new version, not a range to publish.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/

/** Parses "1.2.3" or "v1.2.3" into [major, minor, patch]; null when it is neither. */
export function parseVersion(version) {
	const m = VERSION.exec(String(version ?? '').trim())
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Parses ">=1.2.3" into [1, 2, 3]; throws on anything else. */
export function parseEngineRange(range) {
	const m = /^>=\s*(\S+)$/.exec(String(range ?? '').trim())
	const v = m && parseVersion(m[1])
	if (!v) throw new Error(`gocommerce.engine must read ">=MAJOR.MINOR.PATCH", not ${JSON.stringify(range)}`)
	return v
}

/** Whether an engine version meets the range. An unreadable version does not. */
export function engineSatisfies(version, range) {
	const v = parseVersion(version)
	if (!v) return false
	const min = parseEngineRange(range)
	for (let i = 0; i < 3; i++) {
		if (v[i] !== min[i]) return v[i] > min[i]
	}
	return true
}

/** The range from this package's package.json. */
export function engineRange() {
	const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
	return pkg.gocommerce?.engine
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const range = engineRange()
	parseEngineRange(range)
	const version = process.argv[2]
	if (!version) {
		console.log(range)
	} else if (engineSatisfies(version, range)) {
		console.log(`engine ${version} meets ${range}`)
	} else {
		console.error(`engine ${version} does not meet this connector's gocommerce.engine ${range}`)
		process.exit(1)
	}
}
