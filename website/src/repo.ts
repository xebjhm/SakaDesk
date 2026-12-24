/**
 * The app's repository on GitHub.
 *
 * Kept apart from config.ts so a page script can import it without pulling in the
 * build-time files config.ts reads (pyproject.toml).
 */
export const GITHUB_REPO = 'xebjhm/SakaDesk';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
