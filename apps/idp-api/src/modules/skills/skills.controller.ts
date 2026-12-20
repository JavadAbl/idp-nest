import { Controller, Get, NotFoundException, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSkillDocument,
  renderIndexPage,
  renderReferencePage,
  renderSkillPage,
  type SkillDoc,
} from './skills-docs.js';

/**
 * Public skill registry for CLIENT AGENTS (docs/14 ecosystem).
 *
 * The repo's skills/ directory holds the integration playbooks an AI agent
 * (or a human on a client team) needs to work against this IdP — the OIDC
 * login flow, claim-based authorization, the /svc/me API, the broker
 * contract. This controller serves them over REST so consumers don't need
 * repo access: a rendered documentation site for browsers, and the raw
 * markdown for agents.
 *
 * Content negotiation (the single route, two representations):
 *   GET /api/skills                  → HTML docs index (JSON with ?format=json)
 *   GET /api/skills/:name            → raw SKILL.md (HTML for browsers)
 *   GET /api/skills/:name/:file      → raw reference file (HTML for browsers)
 *
 * An explicit `?format=html|raw|json` overrides the Accept-based choice; the
 * raw file is always available, so an agent can ask for text/markdown and a
 * browser still gets the documentation page without any separate URL tree.
 *
 * Unauthenticated by design — the content is public documentation for
 * clients of an internal IdP, exactly like the discovery document or the
 * public Swagger at /docs. No secrets live in the skill files.
 *
 * Serving is also traversal-proof: discover() derives every servable path
 * from a directory listing, the requested file must be in that listing,
 * and the final path must still start at the resolved root. A crafted
 * name cannot read anything outside skills/.
 */
const SKILLS_ROOT = findSkillsRoot(dirname(fileURLToPath(import.meta.url)));

function findSkillsRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'skills');
    if (existsSync(candidate) && readdirSync(candidate).some((e) => existsSync(join(candidate, e, 'SKILL.md')))) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return join(from, 'skills'); // clean-empty fallback
}

type Format = 'html' | 'raw' | 'json';

/**
 * Content negotiation: explicit `?format=` wins; otherwise a browser (`Accept`
 * containing `text/html`) gets the rendered docs page, while agents/tooling
 * (no Accept, `*\/*`, `text/markdown`, `application/json`) get the raw file or
 * registry JSON. `fallback` applies to the non-browser remainder.
 */
function resolveFormat(req: Request, explicit: string | undefined, fallback: Format): Format {
  const requested = explicit?.toLowerCase();
  if (requested === 'html') return 'html';
  if (requested === 'json') return 'json';
  if (requested === 'raw' || requested === 'markdown' || requested === 'md') return 'raw';

  const accept = (req.headers.accept ?? '').toLowerCase();
  const wantsHtml = accept.includes('text/html') || accept.includes('application/xhtml+xml');
  const wantsJson = accept.includes('application/json');
  if (wantsHtml && !wantsJson) return 'html';
  if (wantsHtml && wantsJson) return 'json';
  return fallback;
}

@ApiTags('Skills')
@Controller('skills')
export class SkillsController {
  /**
   * The documentation landing page (HTML) or the machine-readable registry
   * (JSON). `?format=json` or `Accept: application/json` returns the registry
   * shape: `{ skills: [{ name, description, references }] }`.
   */
  @Get()
  @ApiOperation({ summary: 'List available agent skills (public documentation site)' })
  @ApiQuery({ name: 'format', required: false, enum: ['html', 'json'], description: 'Response format override' })
  list(@Res() res: Response, @Query('format') format?: string): void {
    const skills = this.readSkills();
    if (resolveFormat(res.req, format, 'json') !== 'html') {
      res.json({
        skills: skills.map(({ name, description, references }) => ({ name, description, references })),
      });
      return;
    }
    res.type('text/html; charset=utf-8').send(renderIndexPage(skills));
  }

  /**
   * A skill's main file: raw SKILL.md by default (the agent file version), or
   * the rendered documentation page for browsers (`Accept: text/html` or
   * `?format=html`). The `.md` suffix (`/api/skills/idp-auth.md`) is an alias
   * that always returns the raw file regardless of Accept.
   */
  @Get(':name')
  @ApiOperation({ summary: 'Fetch a skill — raw SKILL.md or the rendered docs page' })
  @ApiQuery({ name: 'format', required: false, enum: ['html', 'raw'], description: 'Response format override' })
  serveMain(
    @Param('name') rawName: string,
    @Res() res: Response,
    @Query('format') format?: string,
  ): void {
    const explicitFile = rawName.endsWith('.md');
    const name = explicitFile ? rawName.slice(0, -3) : rawName;
    const skill = this.readSkills().find((s) => s.name === name);
    if (!skill) throw new NotFoundException(`unknown skill '${rawName}'`);

    if (!explicitFile && resolveFormat(res.req, format, 'raw') === 'html') {
      const all = this.readSkills();
      res.type('text/html; charset=utf-8').send(renderSkillPage(all, skill));
      return;
    }
    res.type('text/markdown; charset=utf-8').send(skill.raw);
  }

  /**
   * A reference doc inside a skill — `GET /api/skills/idp-client/references/auth.md`.
   * Express 5 / path-to-regexp 8 dropped the bare `*` param (it throws at
   * route registration), so the catch-all is the NAMED wildcard `*file` —
   * which arrives split into segments (`['references','auth.md']`), hence the
   * join. The composed path must still be an entry the listing knows about.
   */
  @Get(':name/*file')
  @ApiOperation({ summary: 'Fetch a skill reference file' })
  serveReference(
    @Param('name') name: string,
    @Param('file') file: string | string[],
    @Res() res: Response,
    @Query('format') format?: string,
  ): void {
    const relative = Array.isArray(file) ? file.join('/') : file;
    const skills = this.readSkills();
    const skill = skills.find((s) => s.name === name);
    if (!skill) throw new NotFoundException(`unknown skill '${name}'`);

    if (!skill.references.includes(relative) && relative !== 'SKILL.md') {
      throw new NotFoundException(`'${relative}' is not part of skill '${name}'`);
    }

    const raw = this.readSafe(name, relative);
    if (resolveFormat(res.req, format, 'raw') === 'html') {
      res.type('text/html; charset=utf-8').send(renderReferencePage(skills, skill, relative, raw));
      return;
    }
    res.type('text/markdown; charset=utf-8').send(raw);
  }

  /** Read a servable file, refusing anything outside the resolved root. */
  private readSafe(name: string, relative: string): string {
    const absolute = join(SKILLS_ROOT, name, relative);
    // Belt and braces: discover() already derived every served path from a
    // directory listing, so a crafted name cannot escape the root.
    if (!absolute.startsWith(SKILLS_ROOT + '/') || !existsSync(absolute)) {
      throw new NotFoundException('skill file not found');
    }
    return readFileSync(absolute, 'utf-8');
  }

  /** Every skill directory that has a SKILL.md, with its parsed document. */
  private readSkills(): SkillDoc[] {
    if (!existsSync(SKILLS_ROOT)) return [];
    const skills: SkillDoc[] = [];
    for (const entry of readdirSync(SKILLS_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillMd = join(SKILLS_ROOT, entry.name, 'SKILL.md');
      if (!existsSync(skillMd)) continue;

      const references: string[] = [];
      const refsDir = join(SKILLS_ROOT, entry.name, 'references');
      if (existsSync(refsDir)) {
        for (const ref of readdirSync(refsDir)) {
          if (ref.endsWith('.md')) references.push(`references/${ref}`);
        }
        references.sort();
      }

      const raw = readFileSync(skillMd, 'utf-8');
      const doc = parseSkillDocument(entry.name, raw, references);
      // Frontmatter description is canonical; the body's first non-heading
      // paragraph is a fallback for a skill file that omitted it.
      if (!doc.description) {
        const fallback = doc.body.split('\n').find((l) => l.trim() && !l.startsWith('#'));
        doc.description = fallback?.trim().slice(0, 200) ?? '';
      }
      skills.push(doc);
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return skills;
  }
}
