import { readFile, writeFile } from 'node:fs/promises'

const tag = process.argv[2]
if (process.argv.length !== 3 || !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(tag)) {
  throw new Error('Usage: node scripts/update-plugin-index.mjs v0.2.0')
}

const indexFile = new URL('../plugin-index.json', import.meta.url)
const index = JSON.parse(await readFile(indexFile, 'utf8'))
const plugin = index.plugins.find(entry => entry.name === '@local/dsh-study')
const repository = 'https://github.com/via103/dsh-study-kit'
const api = 'https://api.github.com/repos/via103/dsh-study-kit'
if (index.format !== 1 || plugin?.repository?.url !== repository) throw new Error('Unexpected plugin index.')

async function get(path) {
  const response = await fetch(`${api}/${path}`, {
    headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'dsh-study-kit-release-index' },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${path}.`)
  return response.json()
}

const [release, ref] = await Promise.all([get(`releases/tags/${tag}`), get(`git/ref/tags/${tag}`)])
const published = Math.floor(Date.parse(release.published_at) / 1_000)
if (release.tag_name !== tag || release.draft !== false || !Number.isSafeInteger(published) || published <= 0) {
  throw new Error(`${tag} must be a published GitHub release.`)
}
const version = tag.slice(1)
if (release.prerelease !== version.includes('-')) throw new Error('The tag and GitHub prerelease setting disagree.')
if (ref.ref !== `refs/tags/${tag}`) throw new Error(`GitHub did not return the exact tag ${tag}.`)
const target = ref.object?.type === 'tag' ? (await get(`git/tags/${ref.object.sha}`)).object : ref.object
if (target?.type !== 'commit' || !/^[0-9a-f]{40}$/.test(target.sha)) throw new Error('The tag must point to a commit.')

const file = await get(`contents/package.json?ref=${target.sha}`)
if (file.encoding !== 'base64') throw new Error('GitHub did not return the release manifest.')
const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
const engines = manifest.engines?.dsh
if (manifest.name !== plugin.name || manifest.version !== version || typeof engines !== 'string' || !engines || !manifest.dsh?.bundle?.patch) {
  throw new Error('The tagged package name, version, DSH requirement or bundle patch does not match this release.')
}

const existing = plugin.versions.find(entry => entry.version === version)
if (existing) {
  if (existing.source.type !== 'git' || existing.source.url !== repository || existing.source.commit !== target.sha
    || existing.engines?.dsh !== engines || existing.publishTimestamp !== published) {
    throw new Error(`${version} already exists with different release metadata. Publish a new version for changes.`)
  }
  console.log(`${tag} is already indexed at ${target.sha}.`)
} else {
  plugin.versions.unshift({
    version,
    publishTimestamp: published,
    source: { type: 'git', url: repository, commit: target.sha },
    engines: { dsh: engines },
  })
  await writeFile(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  console.log(`${tag} indexed at ${target.sha}. Commit plugin-index.json to publish the update.`)
}
