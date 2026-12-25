/**
 * Makes the download buttons download the installer itself.
 *
 * In the HTML every download button links to the page of the newest published release
 * (see DOWNLOAD_URL in config.ts). That link can never break, but a visitor has to find
 * the installer among the files listed there. On a Windows PC this script asks GitHub
 * which installer the newest published release holds and points the buttons at that file,
 * so one click starts the download.
 *
 * The button keeps its release-page link, and a click opens that page, when
 * - the visitor is not on Windows (the installer is of no use there, and a phone should
 *   not start a download of its size),
 * - the page's scripts do not run, or
 * - GitHub does not answer in time, or names no installer.
 *
 * The installer's address is read from GitHub's listing of the newest PUBLISHED release,
 * never built from the version in pyproject.toml, so it cannot point at a file that is
 * not there yet (XREPO-06 / SD-AUX-07). GitHub is asked once per page view, and only when
 * the visitor reaches for a download button.
 */
import { GITHUB_REPO, GITHUB_REPO_URL } from './repo';

/** GitHub's public listing of the newest published release. */
const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

/** Every file of a published release is served under this address. */
const RELEASE_FILE_PREFIX = `${GITHUB_REPO_URL}/releases/download/`;

/** The release workflow names the installer `SakaDesk-<version>-Setup.exe`. */
const INSTALLER_SUFFIX = '-Setup.exe';

/** How long a click waits for GitHub's answer before it opens the release page. */
const LOOKUP_TIMEOUT_MS = 3000;

/** The installer's address in a release listing, or null when the listing names none. */
function installerOf(release: unknown): string | null {
  if (typeof release !== 'object' || release === null) return null;
  const assets = (release as { assets?: unknown }).assets;
  if (!Array.isArray(assets)) return null;
  for (const asset of assets) {
    if (typeof asset !== 'object' || asset === null) continue;
    const { name, browser_download_url: url } = asset as {
      name?: unknown;
      browser_download_url?: unknown;
    };
    if (
      typeof name === 'string' &&
      name.endsWith(INSTALLER_SUFFIX) &&
      typeof url === 'string' &&
      // Only ever send a visitor to a file of this repository's releases.
      url.startsWith(RELEASE_FILE_PREFIX)
    ) {
      return url;
    }
  }
  return null;
}

let lookup: Promise<string | null> | undefined;

/** The newest published installer's address, or null when GitHub does not say. Asked once. */
function findInstaller(): Promise<string | null> {
  if (lookup) return lookup;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  lookup = fetch(LATEST_RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: controller.signal,
  })
    .then((response) => (response.ok ? response.json() : null))
    .then(installerOf)
    .catch(() => null)
    .finally(() => window.clearTimeout(timer));
  return lookup;
}

/** Whether the visitor's browser says it runs on Windows. */
function onWindows(): boolean {
  return /\bWindows NT\b/.test(navigator.userAgent);
}

/** Whether a click is a plain one, which the browser would follow in this tab. */
function isPlainClick(event: MouseEvent): boolean {
  return (
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  );
}

/**
 * Points the given download buttons at the newest installer, on Windows only.
 *
 * Reaching for a button (pointer over it, or keyboard focus on it) starts the lookup and,
 * once GitHub has answered, every button links to the installer. A plain click that comes
 * before the answer waits for it, then starts the download; with no answer it opens the
 * release page the button links to.
 */
export function wireInstallerLinks(buttons: Iterable<HTMLAnchorElement>): void {
  if (!onWindows()) return;
  const all = [...buttons];

  const point = (): Promise<string | null> =>
    findInstaller().then((url) => {
      if (url) for (const button of all) button.href = url;
      return url;
    });

  for (const button of all) {
    button.addEventListener('pointerenter', () => void point(), { once: true });
    button.addEventListener('focus', () => void point(), { once: true });
    button.addEventListener('click', (event) => {
      // Already the installer: the browser's own handling downloads it.
      if (button.href.startsWith(RELEASE_FILE_PREFIX)) return;
      if (!isPlainClick(event)) return;
      event.preventDefault();
      const page = button.href;
      void point().then((url) => window.location.assign(url ?? page));
    });
  }
}
