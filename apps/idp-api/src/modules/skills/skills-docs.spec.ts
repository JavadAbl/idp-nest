import { describe, expect, it } from 'vitest';
import {
  parseFrontmatter,
  parseSkillDocument,
  renderIndexPage,
  renderMarkdown,
  renderReferencePage,
  renderSkillPage,
  type SkillDoc,
} from './skills-docs.js';

const SKILL_MD = `---
name: idp-sample
description: A sample skill for the docs site.
---

# Sample Skill

Intro paragraph with **bold** and \`code\`.

## Section One

Body text.

### Nested Section

More text.

## Section One

Duplicate heading.
`;

const skillFrom = (raw = SKILL_MD, name = 'idp-sample'): SkillDoc =>
  parseSkillDocument(name, raw, ['references/extra.md']);

describe('skill frontmatter + document parsing', () => {
  it('reads name and description and strips the frontmatter from the body', () => {
    const parsed = parseFrontmatter(SKILL_MD);
    expect(parsed.name).toBe('idp-sample');
    expect(parsed.description).toBe('A sample skill for the docs site.');
    expect(parsed.body).not.toContain('name: idp-sample');
    expect(parsed.body).toContain('# Sample Skill');
  });

  it('falls back to the body when there is no frontmatter', () => {
    const parsed = parseFrontmatter('# Plain\n\nHello');
    expect(parsed.name).toBeNull();
    expect(parsed.description).toBe('');
    expect(parsed.body).toBe('# Plain\n\nHello');
  });

  it('extracts the first H1 as the title and keeps the directory name as the skill id', () => {
    const doc = skillFrom();
    expect(doc.name).toBe('idp-sample');
    expect(doc.title).toBe('Sample Skill');
    expect(doc.raw).toBe(SKILL_MD);
    expect(doc.body.trimStart().startsWith('# Sample Skill')).toBe(true);
  });
});

describe('markdown rendering', () => {
  it('renders headings with unique ids and a flat heading list', () => {
    const { html, headings } = renderMarkdown(parseFrontmatter(SKILL_MD).body);
    expect(headings.map((h) => h.depth)).toEqual([1, 2, 3, 2]);
    expect(headings.map((h) => h.id)).toEqual(['sample-skill', 'section-one', 'nested-section', 'section-one-1']);
    expect(html).toContain('<h2 id="section-one">');
    expect(html).toContain('<h2 id="section-one-1">');
  });

  it('escapes raw HTML rather than passing it through', () => {
    const { html } = renderMarkdown('Hello <script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('rejects non-http(s) link targets', () => {
    const { html } = renderMarkdown('[bad](javascript:alert(1))');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="#"');
  });

  it('renders GFM tables', () => {
    const { html } = renderMarkdown('| a | b |\n| - | - |\n| 1 | 2 |');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>a</th>');
  });
});

describe('docs page shell', () => {
  it('renders the index with all skills and both links per skill', () => {
    const html = renderIndexPage([skillFrom()]);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('IdP Client Skills');
    expect(html).toContain('href="/api/skills/idp-sample"');
    expect(html).toContain('href="/api/skills/idp-sample.md"');
    // The skill name (not only its document title) is shown on the card.
    expect(html).toContain('<span class="card-kicker">idp-sample</span>');
    expect(html).not.toContain('sso.corp.local');
    expect(html).toContain('Accept: text/markdown');
    // no inline script — helmet's CSP allows same-origin script only
    expect(html).not.toMatch(/<script/i);
  });

  it('renders a skill page with TOC, active nav item and raw link', () => {
    const skill = skillFrom();
    const html = renderSkillPage([skill], skill);
    expect(html).toContain('<title>Sample Skill — IdP Client Skills</title>');
    expect(html).toContain('class="nav-item active" href="/api/skills/idp-sample" aria-current="page"');
    expect(html).toContain('<nav class="toc"');
    expect(html).toContain('href="#section-one"');
    expect(html).toContain('href="/api/skills/idp-sample.md"');
    expect(html).toContain('<article class="article">');
  });

  it('renders a reference page inside the parent skill shell', () => {
    const skill = skillFrom();
    const html = renderReferencePage([skill], skill, 'references/extra.md', '# Extra\n\nDetails');
    expect(html).toContain('href="/api/skills/idp-sample"');
    expect(html).toContain('references/extra.md');
    expect(html).toContain('<h1 id="extra">');
  });

  it('falls back to a no-TOC layout when the document has no h2/h3', () => {
    const flat = skillFrom('---\nname: flat\ndescription: Flat.\n---\n\n# Flat\n\nJust text.');
    const html = renderSkillPage([flat], flat);
    expect(html).toContain('class="layout no-toc"');
    expect(html).not.toContain('<nav class="toc"');
  });
});
