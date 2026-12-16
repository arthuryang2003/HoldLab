const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const DEFAULT_REPO = 'arthuryang2003/HoldLab'
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const DEFAULT_MIRROR_PREFIXES = ['https://gh-proxy.com/', 'https://ghfast.top/']
const RESPONSE_TIMEOUT_MS = 10_000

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
  const versioned = preferPortable
    ? /^holdlab-v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?\.exe$/i
    : /^holdlab-setup-v\d+\.\d+\.\d+(?:[-+][\w.+-]+)?\.exe$/i
  return assets.find((asset) => versioned.test(asset?.name))
    ?? assets.find((asset) => asset?.name?.toLowerCase() === preferred)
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

function launchDetached(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { detached: true, stdio: 'ignore', ...options })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

function launchInstaller(filePath) {
  return launchDetached(filePath, [])
}

function launchPortableUpdater(scriptPath, { source, target }) {
  return launchDetached('cmd.exe', ['/d', '/v:off', '/s', '/c', '""%HOLDLAB_UPDATE_SCRIPT%""'], {
    // Windows passes the environment as Unicode even when cmd has no console code page.
    env: {
      ...process.env,
      HOLDLAB_UPDATE_SCRIPT: scriptPath,
      HOLDLAB_UPDATE_SOURCE: source,
      HOLDLAB_UPDATE_TARGET: target,
    },
    windowsHide: true,
    windowsVerbatimArguments: true,
  })
}

function portableUpdateScript() {
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'chcp 65001 >nul',
    'ping -n 3 127.0.0.1 >nul',
    'set "attempts=0"',
    ':replace',
    'move /Y "%HOLDLAB_UPDATE_SOURCE%" "%HOLDLAB_UPDATE_TARGET%" >nul 2>&1',
    'if not errorlevel 1 goto restart',
    'set /a attempts+=1 >nul',
    'if %attempts% geq 30 goto cleanup',
    'ping -n 2 127.0.0.1 >nul',
    'goto replace',
    ':restart',
    'start "" /b "%HOLDLAB_UPDATE_TARGET%"',
    ':cleanup',
    'del /f /q "%~f0"',
    '',
  ].join('\r\n')
}

async function fetchDownload(url) {
  for (let redirects = 0; ; redirects += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('等待下载响应超时')), RESPONSE_TIMEOUT_MS)
    let response
    try {
      response = await fetch(url, { redirect: 'manual', signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 200 && response.body) return response
    await response.body?.cancel()
    if (!REDIRECT_STATUSES.has(response.status)) throw new Error(`HTTP ${response.status}`)
    if (redirects === 5) throw new Error('下载重定向次数超过限制')
    const location = response.headers.get('location')
    if (!location) throw new Error('下载重定向缺少目标地址')
    url = httpUrl(location, url)
  }
}

class UpdateService {
  constructor({
    currentVersion,
    repo = DEFAULT_REPO,
    apiBaseUrl = 'https://api.github.com',
    downloadDir = path.join(os.tmpdir(), 'HoldLab-updates'),
    launcher = launchInstaller,
    portableExePath = process.env.PORTABLE_EXECUTABLE_FILE || null,
    portableLauncher = launchPortableUpdater,
    mirrorPrefixes = DEFAULT_MIRROR_PREFIXES,
  }) {
    this.currentVersion = currentVersion
    this.repo = repo
    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, '')
    this.downloadDir = downloadDir
    this.launcher = launcher
    this.portableExePath = portableExePath ? path.resolve(portableExePath) : null
    this.isPortable = Boolean(portableExePath)
    this.portableLauncher = portableLauncher
    this.mirrorPrefixes = mirrorPrefixes
  }

  async checkForUpdates() {
    const { currentVersion, repo, apiBaseUrl, isPortable } = this
    const releasesUrl = `${apiBaseUrl}/repos/${repo}/releases`
    const fetchRelease = (url) => fetch(url, {
      headers: {
        'User-Agent': `HoldLab/${currentVersion}`,
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
    })
    try {
      let response = await fetchRelease(`${releasesUrl}/latest`)
      const useReleaseList = response.status === 404
      if (useReleaseList) {
        await response.body?.cancel()
        response = await fetchRelease(`${releasesUrl}?per_page=10`)
        if (response.status === 404) {
          await response.body?.cancel()
          return {
            ok: false,
            currentVersion,
            isPortable,
            error: '无法获取版本信息：仓库当前可能为私有仓库或暂无访问权限（HTTP 404），请确认 GitHub 仓库已设为公开（Public）',
          }
        }
      }
      if (response.status !== 200) {
        await response.body?.cancel()
        throw new Error(`HTTP ${response.status}`)
      }
      const data = await response.json()
      const release = useReleaseList ? data.find((entry) => !entry.draft) : data
      if (useReleaseList && !release) {
        return {
          ok: true,
          hasUpdate: false,
          currentVersion,
          isPortable,
          latestVersion: currentVersion,
          message: '当前已是最新版本（暂无已发布的安装程序）',
        }
      }
      return {
        ok: true,
        hasUpdate: compareVersions(release.tag_name, currentVersion) > 0,
        currentVersion,
        isPortable,
        latestVersion: release.tag_name,
        releaseName: release.name,
        notes: release.body,
        publishedAt: release.published_at,
        htmlUrl: release.html_url,
        asset: pickReleaseAsset(release.assets, { preferPortable: isPortable }),
      }
    } catch (error) {
      return { ok: false, currentVersion, isPortable, error: `检查更新失败：${error.message}` }
    }
  }

  async downloadUpdate({ downloadUrl, fileName, onProgress } = {}) {
    try {
      const primaryUrl = httpUrl(downloadUrl)
      if (typeof fileName !== 'string') throw new Error('下载文件名无效')
      fileName = path.win32.basename(path.basename(fileName))
      validateFileName(fileName)
      let filePath = path.resolve(this.downloadDir, fileName)
      if (filePath.toLowerCase() === this.portableExePath?.toLowerCase()) {
        filePath = path.resolve(this.downloadDir, 'HoldLab-updates', fileName)
      }
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      // Older versions used a fixed partial filename. Each new attempt owns its partial file.
      await fs.rm(`${filePath}.part`, { force: true })

      const candidates = [primaryUrl]
      if (primaryUrl.href.startsWith('https://github.com/')) {
        for (const prefix of this.mirrorPrefixes) candidates.push(`${prefix}${downloadUrl}`)
      }
      const errors = []
      for (const candidate of candidates) {
        try {
          const size = await this.downloadCandidate(httpUrl(candidate), filePath, onProgress)
          return { ok: true, filePath, fileName, size }
        } catch (error) {
          errors.push(error.message)
        }
      }
      throw new Error(errors.join('；'))
    } catch (error) {
      return { ok: false, error: `下载更新失败：${error.message}` }
    }
  }

  async downloadCandidate(url, filePath, onProgress) {
    const partialPath = path.join(path.dirname(filePath), `holdlab-${randomUUID()}.part`)
    const partialFile = await fs.open(partialPath, 'wx')
    let response
    try {
      response = await fetchDownload(url)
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
      return received
    } catch (error) {
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {})
      await partialFile.close().catch(() => {})
      await fs.unlink(partialPath).catch(() => {})
      throw error
    }
  }

  async installUpdate(filePath) {
    try {
      if (typeof filePath !== 'string' || path.extname(filePath).toLowerCase() !== '.exe') {
        throw new Error('安装文件必须为 .exe 文件')
      }
      const resolvedPath = path.resolve(filePath)
      if (!(await fs.stat(resolvedPath)).isFile()) throw new Error('安装路径必须指向文件')
      if (this.portableExePath && !/setup/i.test(path.basename(resolvedPath))) {
        if (resolvedPath.toLowerCase() === this.portableExePath.toLowerCase()) {
          throw new Error('更新文件与当前便携版路径相同')
        }
        if (/["\r\n]/.test(resolvedPath) || /["\r\n]/.test(this.portableExePath)) {
          throw new Error('更新文件路径无效')
        }
        await fs.mkdir(this.downloadDir, { recursive: true })
        const scriptPath = path.resolve(this.downloadDir, `holdlab-update-${randomUUID()}.cmd`)
        await fs.writeFile(scriptPath, portableUpdateScript(), { encoding: 'utf8', flag: 'wx' })
        try {
          const launchError = await this.portableLauncher(scriptPath, { source: resolvedPath, target: this.portableExePath })
          if (typeof launchError === 'string' && launchError) throw new Error(launchError)
        } catch (error) {
          await fs.unlink(scriptPath).catch(() => {})
          throw error
        }
        return { ok: true, mode: 'portable' }
      }
      const launchError = await this.launcher(resolvedPath)
      if (typeof launchError === 'string' && launchError) throw new Error(launchError)
      return { ok: true, mode: 'installer' }
    } catch (error) {
      return { ok: false, error: `启动安装程序失败：${error.message}` }
    }
  }
}

module.exports = { UpdateService, compareVersions, pickReleaseAsset, DEFAULT_REPO }
