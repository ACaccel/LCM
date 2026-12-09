// The repository whose docs the console links to when the build names none or
// one that is not on GitHub.
const upstream = "https://github.com/ACaccel/LCM";

const github = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/**
 * The web address of a file in the repository the console was built from, at
 * its main branch. The build passes that repository's clone URL (make sets
 * VITE_LCM_REPOSITORY from the checkout's origin), so a fork links to its own
 * docs; other hosts fall back to the upstream repository.
 */
export function repositoryFile(path: string, repository: string | undefined): string {
  const m = github.exec(repository ?? "");
  const repo = m ? `https://github.com/${m[1]}/${m[2]}` : upstream;
  return `${repo}/blob/main/${path}`;
}

/** A doc of this build's repository; path is relative to the repository root, such as "docs/install.md#rerun-and-check". */
export function docsUrl(path: string): string {
  return repositoryFile(path, import.meta.env.VITE_LCM_REPOSITORY);
}
