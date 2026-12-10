const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const DEFAULT_REPO = 'arthuryang2003/HoldLab'
const REDIRECT_STATUSES = new Set([301, 302, 307, 308])

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
    String(version).trim().replace(/^v/i, ''),
  )
  if (!match) throw new Error(`无效的版本号：${version}`)
  return { core: match.slice(1, 4).map(BigInt), prerelease: match[4]?.split('.') }
}

function compareValues(left, right) {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (let index = 0; index < a.core.length; index += 1) {
    const order = compareValues(a.core[index], b.core[index])
    if (order) return order
  }
  if (!a.prerelease || !b.prerelease) {
    return compareValues(Boolean(b.prerelease), Boolean(a.prerelease))
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftId = a.prerelease[index]
    const rightId = b.prerelease[index]
    const leftNumeric = /^\d+$/.test(leftId)
    const rightNumeric = /^\d+$/.test(rightId)
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    const order = leftNumeric
      ? compareValues(BigInt(leftId), BigInt(rightId))
      : compareValues(leftId, rightId)
    if (order) return order
  }
  return compareValues(a.prerelease.length, b.prerelease.length)
}

function pickReleaseAsset(assets, { preferPortable = false } = {}) {
  if (!Array.isArray(assets)) return null
  const preferred = preferPortable ? 'holdlab.exe' : 'holdlab-setup.exe'
  return assets.find((asset) => asset?.name?.toLowerCase() === preferred)
    ?? assets.find((asset) => /\.exe$/i.test(asset?.name))
    ?? null
}

function httpUrl(value, base) {
  const url = new URL(value, base)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('下载地址仅支持 HTTP 和 HTTPS')
  }
  return url
}

function validateFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName
    || path.win32.basename(fileName) !== fileName || /[<>:"|?*\u0000-\u001F]/.test(fileName)
    || /[. ]$/.test(fileName) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(fileName)) {
    throw new Error('下载文件名无效')
  }
}

function launchInstaller(filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(filePath, [], { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

class UpdateService {
  constructor({
    currentVersion,
    repo = DEFAULT_REPO,
    apiBaseUrl = 'https://api.github.com',
    downloadDir = path.join(os.tmpdir(), 'HoldLab-updates'),
    launcher = launchInstaller,
  }) {
    this.currentVersion = currentVersion
    this.repo = repo
    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, '')
    this.downloadDir = downloadDir
    this.launcher = launcher
  }

  async checkForUpdates() {
    const { currentVersion, repo, apiBaseUrl } = this
    try {
      const response = await fetch(`${apiBaseUrl}/repos/${repo}/releases/latest`, {
        headers: {
          'User-Agent': `HoldLab/${currentVersion}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(10_000),
      })
      if (response.status === 404) {
        await response.body?.cancel()
        return {
          ok: true,
          hasUpdate: false,
          currentVersion,
          latestVersion: currentVersion,
          message: '当前已是最新版本（GitHub 暂未发布新版安装程序）',
          releasesUrl: `https://github.com/${repo}/releases`,
        }
      }
      if (response.status !== 200) {
        await response.body?.cancel()
        throw new Error(`HTTP ${response.status}`)
      }
      const release = await response.json()
      return {
        ok: true,
        hasUpdate: compareVersions(release.tag_name, currentVersion) > 0,
        currentVersion,
        latestVersion: release.tag_name,
        releaseName: release.name,
        notes: release.body,
        publishedAt: release.published_at,
        htmlUrl: release.html_url,
        asset: pickReleaseAsset(release.assets),
      }
    } catch (error) {
      return { ok: false, currentVersion, error: `检查更新失败：${error.message}` }
    }
  }

  async downloadUpdate({ downloadUrl, fileName, onProgress } = {}) {
    let partialPath
    let partialFile
    let response
    try {
      let url = httpUrl(downloadUrl)
      if (typeof fileName !== 'string') throw new Error('下载文件名无效')
      fileName = path.win32.basename(path.basename(fileName))
      validateFileName(fileName)
      const filePath = path.resolve(this.downloadDir, fileName)
      await fs.mkdir(this.downloadDir, { recursive: true })
      const candidate = `${filePath}.part`
      partialFile = await fs.open(candidate, 'wx')
      partialPath = candidate

      for (let redirects = 0; ; redirects += 1) {
        response = await fetch(url, { redirect: 'manual' })
        if (!REDIRECT_STATUSES.has(response.status)) break
        await response.body?.cancel()
        if (redirects === 5) throw new Error('下载重定向次数超过限制')
        const location = response.headers.get('location')
        if (!location) throw new Error('下载重定向缺少目标地址')
        url = httpUrl(location, url)
      }

      if (response.status !== 200 || !response.body) throw new Error(`HTTP ${response.status}`)
      const total = response.headers.has('content-encoding')
        ? 0
        : Number(response.headers.get('content-length')) || 0
      let received = 0
      const meter = new Transform({
        transform(chunk, encoding, callback) {
          received += chunk.length
          try {
            onProgress?.({
              received,
              total,
              percent: total ? Math.min(100, Math.floor(received * 100 / total)) : null,
            })
            callback(null, chunk)
          } catch (error) {
            callback(error)
          }
        },
      })

      await pipeline(response.body, meter, partialFile.createWriteStream())
      await fs.rename(partialPath, filePath)
      partialPath = undefined
      return { ok: true, filePath, fileName, size: received }
    } catch (error) {
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
      await partialFile?.close().catch(() => {})
      if (partialPath) await fs.unlink(partialPath).catch(() => {})
      return { ok: false, error: `下载更新失败：${error.message}` }
    }
  }

  async installUpdate(filePath) {
    try {
      if (typeof filePath !== 'string' || path.extname(filePath).toLowerCase() !== '.exe') {
        throw new Error('安装文件必须为 .exe 文件')
      }
      const resolvedPath = path.resolve(filePath)
      if (!(await fs.stat(resolvedPath)).isFile()) throw new Error('安装路径必须指向文件')
      const launchError = await this.launcher(resolvedPath)
      if (typeof launchError === 'string' && launchError) throw new Error(launchError)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: `启动安装程序失败：${error.message}` }
    }
  }
}

module.exports = { UpdateService, compareVersions, pickReleaseAsset, DEFAULT_REPO }
