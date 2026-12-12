// A link a visitor pastes to say where a fix is being made. Only a pull request or an issue on github.com is accepted.

export interface GithubRef {
  owner: string;
  repo: string;
  kind: "pr" | "issue";
  number: number;
  /** The link as stored: https, no query, no fragment, no trailing slash. */
  url: string;
}

const SEG = /^[A-Za-z0-9_.-]{1,100}$/;

export function parseGithubUrl(input: string): GithubRef | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.port !== "" || u.username || u.password) return null;
  const parts = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (parts.length < 4 || parts.length > 5) return null;
  const [owner, repo, type, num, tail] = parts;
  if (!SEG.test(owner) || !SEG.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  if (type !== "pull" && type !== "issues") return null;
  if (!/^[1-9]\d{0,8}$/.test(num)) return null;
  // /pull/12/files and /pull/12/commits are still pull request 12; nothing else is
  if (tail !== undefined && !(type === "pull" && ["files", "commits", "checks"].includes(tail))) return null;
  const kind = type === "pull" ? "pr" : "issue";
  return { owner, repo, kind, number: Number(num), url: `https://github.com/${owner}/${repo}/${type}/${num}` };
}
