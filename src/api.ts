/** Minimal JSON client for the GitLab and GitHub APIs. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class Api {
  readonly root: string;
  readonly #headers: Record<string, string>;
  constructor(root: string, headers: Record<string, string>) {
    this.root = root.replace(/\/$/, '');
    this.#headers = headers;
  }

  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(this.root + path, {
      method,
      // A redirect would send the token somewhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { ...this.#headers, 'User-Agent': 'focus', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new ApiError(res.status, `${method} ${path} answered ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** All pages, up to 2,000 entries. */
  async all<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 20; page++) {
      const part = await this.call<T[]>('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      out.push(...part);
      if (part.length < 100) break;
    }
    return out;
  }
}

/** What both CI entries get from the command line. */
export interface CiInput {
  git: import('./git.ts').Git;
  env: NodeJS.ProcessEnv;
  log: (text: string) => void;
  /** Where to write the interactive report. */
  html?: string;
}

export const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`${name} is not set. Does this run in the right kind of pipeline?`);
  return v;
};
export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
