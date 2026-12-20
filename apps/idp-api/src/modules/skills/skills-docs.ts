import { Marked, type Token } from 'marked';

/**
 * Rendering for the public skills documentation site (`/api/skills`).
 *
 * Two representations share the same route space via content negotiation:
 * - browsers (`Accept: text/html`) get a rendered documentation page — sidebar
 *   navigation, table of contents, styled markdown, and a link to the raw file;
 * - agents / tooling get the raw SKILL.md (`text/markdown`) or the registry
 *   JSON (`application/json`).
 *
 * Rendering is pure functions + `marked` so the controller stays thin and the
 * page can be unit-tested without booting Nest or touching the filesystem.
 * The page ships NO inline script (helmet's default CSP allows only same-origin
 * `script-src 'self'`; the login page follows the same rule), so navigation and
 * layout work with JavaScript disabled.
 */

export interface SkillMeta {
  name: string;
  description: string;
  references: string[];
}

export interface SkillDoc extends SkillMeta {
  /** First markdown H1 in the body, or the skill name when there is none. */
  title: string;
  /** Raw file content, including YAML frontmatter. */
  raw: string;
  /** Markdown body with frontmatter stripped. */
  body: string;
}

export interface Heading {
  depth: number;
  id: string;
  text: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Parse `name`, `description` and the body out of a SKILL.md file. */
export function parseFrontmatter(raw: string): {
  name: string | null;
  description: string;
  body: string;
} {
  const match = FRONTMATTER.exec(raw);
  const yaml = match?.[1] ?? '';
  const unquote = (value: string) => value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  const name = /^name:\s*(.+)$/m.exec(yaml)?.[1];
  const description = /^description:\s*(.+)$/m.exec(yaml)?.[1];
  return {
    name: name ? unquote(name) : null,
    description: description ? unquote(description) : '',
    body: match ? raw.slice(match[0].length) : raw,
  };
}

/** First `# Heading` in the markdown body, stripped of inline formatting. */
function extractTitle(body: string): string | null {
  const line = /^#\s+(.+)$/m.exec(body)?.[1];
  if (!line) return null;
  return line.replace(/[`*_]/g, '').trim() || null;
}

/** Turn one on-disk SKILL.md into a renderable document. */
export function parseSkillDocument(dirName: string, raw: string, references: string[] = []): SkillDoc {
  const { name, description, body } = parseFrontmatter(raw);
  return {
    name: dirName,
    description,
    references,
    title: extractTitle(body) ?? name ?? dirName,
    raw,
    body,
  };
}

function plainText(tokens: Token[]): string {
  return tokens
    .map((token) => {
      const t = token as { text?: unknown; tokens?: Token[] };
      if (Array.isArray(t.tokens) && t.tokens.length > 0) return plainText(t.tokens);
      return typeof t.text === 'string' ? t.text : '';
    })
    .join('');
}

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

function uniqueSlug(text: string, used: Map<string, number>): string {
  const base = slugify(text);
  const seen = used.get(base) ?? 0;
  used.set(base, seen + 1);
  return seen === 0 ? base : `${base}-${seen}`;
}

/**
 * Markdown -> HTML with deterministic heading ids (for the TOC) and raw HTML
 * escaped rather than passed through. Skill files are repo-authored, but the
 * page is served publicly — escaping means no skill edit can inject markup.
 */
export function renderMarkdown(markdown: string): { html: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const usedSlugs = new Map<string, number>();

  const engine = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      heading({ tokens, depth }) {
        const text = plainText(tokens);
        const id = uniqueSlug(text, usedSlugs);
        headings.push({ depth, id, text });
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${escapeHtml(id)}">${inner}<a class="heading-anchor" href="#${escapeHtml(id)}" aria-hidden="true">#</a></h${depth}>\n`;
      },
      html({ text }) {
        return escapeHtml(text);
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const safeHref = /^(?:https?:|mailto:|\/|#)/i.test(href) ? href : '#';
        const external = /^https?:/i.test(safeHref) ? ' target="_blank" rel="noopener noreferrer"' : '';
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${escapeHtml(safeHref)}"${titleAttr}${external}>${inner}</a>`;
      },
    },
  });

  const html = engine.parse(markdown, { async: false }) as string;
  return { html, headings };
}

function renderToc(headings: Heading[]): string {
  const entries = headings.filter((h) => h.depth === 2 || h.depth === 3);
  if (entries.length === 0) return '';
  return `<nav class="toc" aria-label="On this page">
  <p class="toc-title">On this page</p>
  ${entries
    .map(
      (h) =>
        `<a class="toc-link depth-${h.depth}" href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a>`,
    )
    .join('\n  ')}
</nav>`;
}

function renderSidebar(skills: SkillDoc[], activeName?: string): string {
  const overview =
    activeName === undefined
      ? '<a class="nav-item active" href="/api/skills" aria-current="page"><span class="nav-name">Overview</span></a>'
      : '<a class="nav-item" href="/api/skills"><span class="nav-name">Overview</span></a>';
  const items = skills
    .map((skill) => {
      const active = skill.name === activeName;
      const classes = active ? 'nav-item active' : 'nav-item';
      const current = active ? ' aria-current="page"' : '';
      return `<a class="${classes}" href="/api/skills/${encodeURIComponent(skill.name)}"${current} title="${escapeHtml(skill.description)}">
      <span class="nav-name">${escapeHtml(skill.name)}</span>
      <span class="nav-title">${escapeHtml(skill.title)}</span>
    </a>`;
    })
    .join('\n    ');
  return `<aside class="sidebar" aria-label="Skills navigation">
    <p class="side-label">Documentation</p>
    ${overview}
    <p class="side-label">Skills</p>
    ${items}
    <p class="side-note">Agents can fetch any skill as raw markdown:<br /><code>GET /api/skills/&lt;name&gt;</code> with <code>Accept: text/markdown</code>.</p>
  </aside>`;
}

const STYLES = `
  :root {
    --accent: #00b7bd;
    --accent-strong: #00767c;
    --accent-soft: rgba(0, 183, 189, .12);
    --accent-line: rgba(0, 183, 189, .35);
    --bg: #f4f8f9;
    --surface: #ffffff;
    --surface-2: #edf5f6;
    --ink: #17262c;
    --ink-soft: #3c525b;
    --muted: #607982;
    --line: #d6e4e7;
    --code-bg: #0e262d;
    --code-ink: #d8f2f4;
    --radius: 10px;
    --font-sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --accent: #2bd4da;
      --accent-strong: #6ee6ea;
      --accent-soft: rgba(43, 212, 218, .14);
      --accent-line: rgba(43, 212, 218, .4);
      --bg: #09171c;
      --surface: #0f2128;
      --surface-2: #142b33;
      --ink: #e8f4f6;
      --ink-soft: #bdd6dc;
      --muted: #8aaab2;
      --line: #223c45;
      --code-bg: #071317;
      --code-ink: #d8f2f4;
    }
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; scroll-padding-top: 76px; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 16px;
    -webkit-font-smoothing: antialiased;
  }
  a { color: var(--accent-strong); }
  .topbar {
    position: sticky; top: 0; z-index: 20;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    height: 56px; padding: 0 24px;
    background: var(--surface); border-bottom: 1px solid var(--line);
  }
  .brand { display: flex; align-items: center; gap: 10px; color: var(--ink); text-decoration: none; font-weight: 700; letter-spacing: -.01em; }
  .brand-mark {
    display: inline-flex; align-items: center; justify-content: center;
    width: 32px; height: 32px; border-radius: 8px;
    background: linear-gradient(135deg, var(--accent), #00767c);
    color: #fff; font-family: var(--font-mono); font-size: 10px; letter-spacing: .04em;
  }
  .topnav { display: flex; gap: 18px; font-size: .88rem; }
  .topnav a { color: var(--muted); text-decoration: none; }
  .topnav a:hover { color: var(--accent-strong); }
  .layout {
    display: grid; grid-template-columns: 250px minmax(0, 1fr) 220px;
    gap: 36px; max-width: 1360px; margin: 0 auto; padding: 28px 24px 64px;
  }
  .layout.no-toc { grid-template-columns: 250px minmax(0, 1fr); }
  .sidebar { position: sticky; top: 76px; align-self: start; max-height: calc(100vh - 100px); overflow: auto; }
  .side-label { margin: 14px 10px 8px; font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .side-label:first-child { margin-top: 0; }
  .nav-item {
    display: block; margin-bottom: 2px; padding: 8px 10px;
    border: 1px solid transparent; border-radius: 8px;
    color: var(--ink-soft); text-decoration: none;
  }
  .nav-item:hover { background: var(--surface-2); color: var(--ink); }
  .nav-item.active { background: var(--accent-soft); border-color: var(--accent-line); color: var(--accent-strong); }
  .nav-name { display: block; font-family: var(--font-mono); font-size: .82rem; font-weight: 600; }
  .nav-title { display: block; margin-top: 2px; font-size: .76rem; line-height: 1.35; color: var(--muted); }
  .side-note { margin: 16px 10px 0; font-size: .76rem; line-height: 1.55; color: var(--muted); }
  .side-note code, .agent-note code, .hero code {
    font-family: var(--font-mono); font-size: .85em;
    background: var(--accent-soft); padding: .12em .35em; border-radius: 4px;
  }
  .toc { position: sticky; top: 76px; align-self: start; max-height: calc(100vh - 100px); overflow: auto; font-size: .82rem; }
  .toc-title { margin: 0 0 10px; font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
  .toc-link { display: block; padding: 4px 0 4px 10px; border-left: 2px solid var(--line); color: var(--muted); text-decoration: none; line-height: 1.35; }
  .toc-link:hover { color: var(--accent-strong); border-color: var(--accent); }
  .toc-link.depth-3 { padding-left: 22px; font-size: .92em; }
  .content { min-width: 0; }
  .breadcrumb { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; font-size: .82rem; color: var(--muted); }
  .breadcrumb a { color: var(--muted); text-decoration: none; }
  .breadcrumb a:hover { color: var(--accent-strong); }
  .page-actions { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
  .pill {
    display: inline-flex; padding: 3px 9px; border-radius: 999px;
    background: var(--accent-soft); color: var(--accent-strong);
    font-family: var(--font-mono); font-size: .76rem; font-weight: 600;
  }
  .raw-link {
    margin-left: auto; padding: 4px 10px;
    border: 1px solid var(--line); border-radius: 8px; background: var(--surface);
    color: var(--accent-strong); font-size: .8rem; text-decoration: none;
  }
  .raw-link:hover { border-color: var(--accent); }
  .article { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 30px 36px 36px; }
  .article > :first-child { margin-top: 0; }
  .article h1 { margin: 0 0 .7em; font-size: 2rem; line-height: 1.2; letter-spacing: -.02em; color: var(--ink); }
  .article h2 { margin: 1.9em 0 .65em; padding-bottom: .32em; border-bottom: 1px solid var(--line); font-size: 1.4rem; line-height: 1.3; color: var(--ink); }
  .article h3 { margin: 1.55em 0 .5em; font-size: 1.12rem; color: var(--ink); }
  .article h4 { margin: 1.3em 0 .45em; font-size: 1rem; color: var(--ink); }
  .article p, .article li { line-height: 1.68; color: var(--ink-soft); }
  .article p { margin: .85em 0; }
  .article ul, .article ol { margin: .8em 0; padding-left: 1.45em; }
  .article li { margin: .32em 0; }
  .article a { text-decoration-thickness: 1px; text-underline-offset: 2px; }
  .article code { font-family: var(--font-mono); font-size: .87em; background: var(--accent-soft); padding: .12em .36em; border-radius: 4px; }
  .article pre { margin: 1.1em 0; padding: 16px 18px; overflow-x: auto; border-radius: var(--radius); background: var(--code-bg); color: var(--code-ink); line-height: 1.55; }
  .article pre code { background: transparent; padding: 0; color: inherit; font-size: .85rem; }
  .article blockquote { margin: 1.1em 0; padding: .75em 1em; border-left: 3px solid var(--accent); border-radius: 0 var(--radius) var(--radius) 0; background: var(--accent-soft); }
  .article blockquote p { margin: .3em 0; }
  .article table { display: block; width: 100%; margin: 1.2em 0; overflow-x: auto; border-collapse: collapse; font-size: .92rem; }
  .article th, .article td { padding: 8px 12px; border: 1px solid var(--line); text-align: left; vertical-align: top; }
  .article th { background: var(--surface-2); color: var(--ink); font-weight: 600; }
  .article hr { margin: 2em 0; border: 0; border-top: 1px solid var(--line); }
  .article img { max-width: 100%; }
  .heading-anchor { margin-left: .35em; color: var(--muted); text-decoration: none; font-weight: 400; opacity: 0; }
  .article h1:hover .heading-anchor, .article h2:hover .heading-anchor,
  .article h3:hover .heading-anchor, .article h4:hover .heading-anchor { opacity: 1; }
  .hero { padding: 8px 0 4px; }
  .hero h1 { margin: 0 0 .3em; font-size: 2.25rem; line-height: 1.15; letter-spacing: -.025em; color: var(--ink); }
  .hero p { max-width: 64ch; margin: .5em 0 0; color: var(--muted); font-size: 1.04rem; line-height: 1.65; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 16px; margin-top: 26px; }
  .card {
    display: flex; flex-direction: column; gap: 8px; padding: 18px;
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
  }
  .card:hover { border-color: var(--accent); box-shadow: 0 6px 22px rgba(0, 118, 124, .12); }
  .card-kicker { font-family: var(--font-mono); font-size: .76rem; font-weight: 600; color: var(--accent-strong); }
  .card h2 { margin: 0; font-size: 1.04rem; line-height: 1.35; }
  .card h2 a { color: var(--ink); text-decoration: none; }
  .card h2 a:hover { color: var(--accent-strong); }
  .card p { margin: 0; color: var(--muted); font-size: .87rem; line-height: 1.55; }
  .card-foot { display: flex; gap: 14px; margin-top: auto; padding-top: 6px; font-size: .82rem; }
  .card-foot a { text-decoration: none; }
  .card-foot a:hover { text-decoration: underline; }
  .agent-note { margin-top: 32px; padding: 18px 20px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); }
  .agent-note h2 { margin: 0 0 6px; font-size: 1.05rem; }
  .agent-note p { margin: 0; color: var(--ink-soft); font-size: .9rem; line-height: 1.65; }
  .footer { padding: 22px 24px 32px; text-align: center; color: var(--muted); font-size: .8rem; }
  @media (max-width: 1080px) {
    .layout, .layout.no-toc { grid-template-columns: 230px minmax(0, 1fr); }
    .toc { display: none; }
  }
  @media (max-width: 760px) {
    .layout, .layout.no-toc { grid-template-columns: minmax(0, 1fr); gap: 20px; padding: 18px 16px 48px; }
    .sidebar { position: static; max-height: none; }
    .article { padding: 22px 18px 26px; }
    .article h1 { font-size: 1.65rem; }
    .hero h1 { font-size: 1.8rem; }
    .topnav a.secondary { display: none; }
  }
`;

function pageShell(opts: {
  title: string;
  sidebar: string;
  content: string;
  toc?: string;
  hasToc: boolean;
}): string {
  const layoutClass = opts.hasToc ? 'layout' : 'layout no-toc';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${escapeHtml(opts.title)}</title>
  <style>${STYLES}</style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/api/skills">
      <span class="brand-mark">IDP</span>
      <span class="brand-text">Client Skills</span>
    </a>
    <nav class="topnav" aria-label="Site">
      <a href="/api/skills">Docs</a>
      <a class="secondary" href="/docs">Service API Reference</a>
    </nav>
  </header>
  <div class="${layoutClass}">
    ${opts.sidebar}
    <main class="content">
      ${opts.content}
    </main>
    ${opts.hasToc ? opts.toc ?? '' : ''}
  </div>
  <footer class="footer">IdP client integration skills &middot; served by <code>/api/skills</code></footer>
</body>
</html>`;
}

function skillCard(skill: SkillDoc): string {
  const page = `/api/skills/${encodeURIComponent(skill.name)}`;
  const raw = `/api/skills/${encodeURIComponent(skill.name)}.md`;
  return `<article class="card">
        <span class="card-kicker">${escapeHtml(skill.name)}</span>
        <h2><a href="${page}">${escapeHtml(skill.title)}</a></h2>
        <p>${escapeHtml(skill.description)}</p>
        <div class="card-foot">
          <a href="${page}">Read skill &rarr;</a>
          <a href="${raw}">Raw markdown</a>
        </div>
      </article>`;
}

/** The documentation landing page: overview + a card per skill. */
export function renderIndexPage(skills: SkillDoc[]): string {
  const content = `<section class="hero">
        <h1>IdP Client Skills</h1>
        <p>Integration playbooks for services that authenticate against the internal IdP (<code>sso.corp.local</code>) and authorize with its namespaced claim system. Pick the guide for your task &mdash; each is self-contained.</p>
      </section>
      <section class="cards" aria-label="Skills">
      ${skills.map(skillCard).join('\n      ')}
      </section>
      <section class="agent-note">
        <h2>For agents &amp; tooling</h2>
        <p>Every skill is also available as its raw markdown file: request <code>GET /api/skills/&lt;name&gt;</code> with <code>Accept: text/markdown</code> (or <code>?format=raw</code>, or the <code>.md</code> suffix). Discovery JSON lives at <code>GET /api/skills</code> with <code>Accept: application/json</code> or <code>?format=json</code>.</p>
      </section>`;
  return pageShell({
    title: 'IdP Client Skills',
    sidebar: renderSidebar(skills),
    content,
    hasToc: false,
  });
}

/** A single skill rendered as a documentation page. */
export function renderSkillPage(skills: SkillDoc[], skill: SkillDoc): string {
  const { html, headings } = renderMarkdown(skill.body);
  const raw = `/api/skills/${encodeURIComponent(skill.name)}.md`;
  const content = `<nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="/api/skills">Docs</a>
        <span aria-hidden="true">/</span>
        <span>${escapeHtml(skill.name)}</span>
      </nav>
      <div class="page-actions">
        <span class="pill">${escapeHtml(skill.name)}</span>
        <a class="raw-link" href="${raw}">Raw markdown &darr;</a>
      </div>
      <article class="article">
      ${html}
      </article>`;
  return pageShell({
    title: `${skill.title} — IdP Client Skills`,
    sidebar: renderSidebar(skills, skill.name),
    content,
    toc: renderToc(headings),
    hasToc: headings.some((h) => h.depth === 2 || h.depth === 3),
  });
}

/** A reference markdown file inside a skill, rendered in the same shell. */
export function renderReferencePage(skills: SkillDoc[], skill: SkillDoc, relative: string, raw: string): string {
  const { html, headings } = renderMarkdown(raw);
  const label = relative.replace(/^references\//, '');
  const content = `<nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="/api/skills">Docs</a>
        <span aria-hidden="true">/</span>
        <a href="/api/skills/${encodeURIComponent(skill.name)}">${escapeHtml(skill.name)}</a>
        <span aria-hidden="true">/</span>
        <span>${escapeHtml(label)}</span>
      </nav>
      <div class="page-actions">
        <span class="pill">${escapeHtml(skill.name)} / ${escapeHtml(label)}</span>
        <a class="raw-link" href="/api/skills/${encodeURIComponent(skill.name)}/${relative}?format=raw">Raw markdown &darr;</a>
      </div>
      <article class="article">
      ${html}
      </article>`;
  return pageShell({
    title: `${label} — ${skill.name} — IdP Client Skills`,
    sidebar: renderSidebar(skills, skill.name),
    content,
    toc: renderToc(headings),
    hasToc: headings.some((h) => h.depth === 2 || h.depth === 3),
  });
}
