import desktop from './release.json' with { type: 'json' }

export const site = 'https://trexolab-solution.github.io/notiq/'
export const github = 'https://github.com/trexolab-solution/notiq'
export const { version } = desktop
export const release = github + '/releases/tag/v' + version
const { downloads } = desktop
export const systems = {
  windows: {
    name: 'Windows',
    detail: '64-bit desktop',
    files: [
      ['Windows installer', '.exe', downloads.exe],
      ['Windows MSI', '.msi', downloads.msi],
    ],
  },
  linux: {
    name: 'Linux',
    detail: '64-bit desktop',
    files: [
      ['AppImage', '.AppImage', downloads.appImage],
      ['Debian / Ubuntu', '.deb', downloads.deb],
      ['Fedora / RHEL', '.rpm', downloads.rpm],
    ],
  },
  android: {
    name: 'Android',
    detail: 'Vault companion · ARM64',
    files: [['Android companion', '.apk', github + '/releases/download/android/Notiq-android.apk']],
  },
  macos: { name: 'macOS', detail: 'Build from source', files: [] },
}
export const pages = {
  home: {
    path: '',
    title: 'Notiq — SSH Client, Offline Password Manager & Markdown Notes',
    description:
      'Manage servers over SSH and SFTP, store passwords in an encrypted local vault, and keep Markdown runbooks on your PC. Free and open source for Windows and Linux.',
  },
  guide: {
    path: 'guide.html',
    title: 'Notiq Guide — Set Up Notes, Vault, SSH & Sync',
    description:
      'Follow the Notiq setup guide for Markdown, your encrypted vault, SSH connections, browser autofill, Android and optional Google Drive sync.',
  },
  privacy: {
    path: 'privacy.html',
    title: 'Privacy Policy — Notiq',
    description:
      'Understand how Notiq stores local data and handles Google Drive sync, SSH, optional AI tools and other network features.',
  },
  'extension-privacy': {
    path: 'extension-privacy.html',
    title: 'Autofill Extension Privacy Policy — Notiq',
    description:
      'Read about the Notiq Autofill browser extension, its permissions, site access, local storage and how to remove your data.',
  },
}
export const questions = [
  [
    'Is Notiq really free?',
    'Yes. Notiq is open source under the MIT license. The desktop app works without a Notiq account or subscription, and includes the SSH client, vault and Markdown editor.',
  ],
  [
    'Can I use Notiq offline?',
    'Your local vault, Markdown files and whiteboard all work offline. Connecting to a server, checking for updates or syncing devices requires a network.',
  ],
  [
    'Can I bring my existing notes and passwords?',
    'Open an existing folder of .md files without converting them. Import logins from Chrome, Edge, Brave, Bitwarden or KeePass using a CSV export. You can also map custom columns, preview entries and handle duplicates.',
  ],
  [
    'Can I connect from my own terminal?',
    'On Windows, enable “Use from your own terminal” for a saved SSH entry. While Notiq is running, you can connect from PowerShell, Command Prompt or VS Code Remote-SSH. Notiq asks you to approve each new connection.',
  ],
  [
    'How does browser autofill work?',
    'Install the Notiq Autofill extension from the project’s GitHub releases. When a site requests a login, Notiq shows you the site and asks you to choose an entry and approve the fill. Chrome, Edge, Brave and Firefox are supported.',
  ],
  [
    'Can I use AI with my notes?',
    'Yes, if you enable it. Run Ollama on your own computer or connect a provider with your API key. You can chat alongside the current note or get completions as you type.',
  ],
  [
    'What happens if I forget my master password?',
    'Use the recovery key shown when you create the vault. Keep it somewhere safe, separate from your PC. If you lose both the key and your master password, nobody can recover the vault.',
  ],
  [
    'Does Notiq sync between devices?',
    'Sync is optional and off by default. If enabled, Notiq encrypts the vault on your computer before uploading it to your Google Drive. The Android companion can view and autofill synced logins and copy two-step codes. Editing is currently desktop-only.',
  ],
  [
    'Which platforms are supported?',
    'Installers are available for Windows and Linux, plus an Android vault companion. There is no prebuilt macOS installer. Developers can build Notiq for macOS from the source on GitHub.',
  ],
]
