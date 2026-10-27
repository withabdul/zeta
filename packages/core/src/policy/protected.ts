import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { commandWords } from "./shell";

/** Owner-editable lists (05). Later loaded from ~/.zeta/policy/protected.yaml. */
export interface ProtectedConfig {
  denyPatterns: string[];
  deployPatterns: string[];
  secretFiles: string[];
  secretAllow: string[];
  /** Zeta's own settings: the owner, the allowed senders, the time zone. A change needs approval; a read does not. */
  ownerFiles: string[];
  massDeleteLimit: number;
}

export const DEFAULT_PROTECTED: ProtectedConfig = {
  denyPatterns: ["format [a-z]:", "diskpart", "mkfs", "dd if="],
  deployPatterns: [
    "git push .*(main|master|production)",
    "git push --force",
    "(vercel|netlify|fly|railway|wrangler) .*deploy",
    "docker push",
    "npm publish|bun publish",
    "kubectl (apply|delete)",
  ],
  secretFiles: [
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/id_rsa*",
    "**/id_ed25519*",
    "~/.ssh/**",
    "~/.aws/credentials",
    "**/credentials.json",
    "**/.npmrc",
    "~/.zeta/secrets/**",
  ],
  secretAllow: ["**/.env.example"],
  ownerFiles: ["~/.zeta/config.json"],
  massDeleteLimit: 10,
};

const WIN = process.platform === "win32";

function canon(p: string): string {
  const s = p.replace(/\\/g, "/");
  return WIN ? s.toLowerCase() : s;
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? path.join(homedir(), p.slice(1)) : p;
}

/** Absolute, symlink-resolved, forward slashes, lower case on Windows. */
export function normalizePath(p: string, cwd: string): string {
  let abs = path.resolve(cwd, expandHome(p));
  try {
    abs = realpathSync(abs);
  } catch {
    // Path does not exist yet; match on the resolved name.
  }
  return canon(abs);
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export class ProtectedRules {
  private readonly deny: RegExp[];
  private readonly deploy: RegExp[];
  private readonly secret: Bun.Glob[];
  private readonly allow: Bun.Glob[];
  private readonly owner: Bun.Glob[];

  constructor(readonly config: ProtectedConfig = DEFAULT_PROTECTED) {
    this.deny = config.denyPatterns.map((p) => new RegExp(p, "i"));
    this.deploy = config.deployPatterns.map((p) => new RegExp(p, "i"));
    this.secret = config.secretFiles.map((p) => new Bun.Glob(canon(expandHome(p))));
    this.allow = config.secretAllow.map((p) => new Bun.Glob(canon(expandHome(p))));
    this.owner = config.ownerFiles.map((p) => new Bun.Glob(canon(expandHome(p))));
  }

  isOwnerFile(p: string, cwd: string): boolean {
    const n = normalizePath(p, cwd);
    return this.owner.some((g) => g.match(n));
  }

  /** Any word of the command that names an owner file. A command can change a file in many ways, so each reference counts. */
  ownerFileRefs(part: string, cwd: string): string[] {
    return this.pathWords(part).filter((w) => this.isOwnerFile(w, cwd));
  }

  private pathWords(part: string): string[] {
    return commandWords(part)
      .slice(1)
      .filter((w) => !w.startsWith("-") && !/^[a-z]+:\/\//i.test(w));
  }

  isDenied(part: string): boolean {
    return this.deny.some((r) => r.test(part));
  }

  isDeploy(part: string): boolean {
    return this.deploy.some((r) => r.test(part));
  }

  isSecretPath(p: string, cwd: string): boolean {
    const n = normalizePath(p, cwd);
    return this.secret.some((g) => g.match(n)) && !this.allow.some((g) => g.match(n));
  }

  /** Any word of the command that names a secret file. */
  secretRefs(part: string, cwd: string): string[] {
    return this.pathWords(part).filter((w) => this.isSecretPath(w, cwd));
  }

  /** Folder delete, recursive delete, wildcard delete, delete above the limit, or bulk discard of changes. */
  massDelete(part: string, cwd: string): string | undefined {
    const words = commandWords(part);
    const cmd = words[0]?.toLowerCase();
    if (!cmd) return undefined;
    const rest = words.slice(1);
    const isFlag = (w: string) => w.startsWith("-") || /^\/[a-z]$/i.test(w);
    const flags = rest.filter(isFlag);
    const targets = rest.filter((w) => !isFlag(w));

    if (cmd === "git") {
      const sub = rest.join(" ");
      if (/^clean\b.*-\w*f/.test(sub)) return "git clean";
      if (/^reset\b.*--hard/.test(sub)) return "git reset --hard";
      if (/^(checkout|restore)\b.*(\s|^)\.(\s|$)/.test(sub)) return "discard all changes";
      return undefined;
    }

    const recursiveFlag: Record<string, RegExp> = {
      rm: /^(-[a-z]*r[a-z]*|--recursive)$/i,
      del: /^\/s$/i,
      erase: /^\/s$/i,
      "remove-item": /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i, // -Recurse and its abbreviations
      ri: /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i,
    };
    const isRmdir = cmd === "rmdir" || cmd === "rd";
    if (!isRmdir && !(cmd in recursiveFlag) && cmd !== "unlink") return undefined;

    if (isRmdir) return "folder delete";
    const flag = recursiveFlag[cmd];
    if (flag && flags.some((f) => flag.test(f))) return "recursive delete";
    if (targets.some((t) => /[*?]/.test(t))) return "wildcard delete";
    if (targets.length > this.config.massDeleteLimit) return `delete of ${targets.length} files`;
    if (targets.some((t) => isDirectory(path.resolve(cwd, expandHome(t))))) return "folder delete";
    return undefined;
  }
}
