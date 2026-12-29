const repo = 'https://github.com/trexolab-solution/notiq'

// Ignore signatures, updater metadata, browser extensions and server helper packages.
const packages = {
  exe: /^Notiq_[0-9.]+_x64-setup\.exe$/,
  msi: /^Notiq_[0-9.]+_x64_en-US\.msi$/,
  appImage: /^Notiq_[0-9.]+_amd64\.AppImage$/,
  deb: /^Notiq_[0-9.]+_amd64\.deb$/,
  rpm: /^Notiq-[0-9.]+-\d+\.x86_64\.rpm$/,
}

export function selectRelease(release) {
  const { tag_name: tag, assets } = release
  if (
    release.draft !== false ||
    release.prerelease !== false ||
    !/^v\d+\.\d+\.\d+$/.test(tag) ||
    !Array.isArray(assets)
  ) {
    throw new Error('Expected a published stable Notiq desktop release')
  }
  const version = tag.slice(1)
  const downloads = {}
  for (const [key, pattern] of Object.entries(packages)) {
    const matches = assets.filter(
      (asset) =>
        pattern.test(asset.name) &&
        asset.name.startsWith(key === 'rpm' ? 'Notiq-' + version + '-' : 'Notiq_' + version + '_'),
    )
    if (matches.length !== 1) throw new Error('Expected exactly one ' + key + ' installer for ' + tag)
    const file = matches[0]
    if (
      file.state !== 'uploaded' ||
      !(file.size > 0) ||
      file.browser_download_url !== repo + '/releases/download/' + tag + '/' + file.name
    ) {
      throw new Error('Invalid or incomplete ' + key + ' installer for ' + tag)
    }
    downloads[key] = file.browser_download_url
  }
  return { version, downloads }
}
