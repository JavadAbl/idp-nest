import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Public skill registry for CLIENT AGENTS (docs/14 ecosystem).
 *
 * The repo's skills/ directory holds the integration playbooks an AI agent
 * (or a human on a client team) needs to work against this IdP — the OIDC
 * login flow, claim-based authorization, the /svc/me API, the broker
 * contract. This controller serves them over REST so agents don't need repo
 * access: discover what exists via GET /api/skills, then fetch one via
 * GET /api/skills/:name (markdown, read as-is).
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

@ApiTags('Skills')
@Controller('skills')
export class SkillsController {
  /** One entry per skill directory that has a SKILL.md. */
  @Get()
  @ApiOperation({ summary: 'List available agent skills (public)' })
  list(): { skills: { name: string; description: string; references: string[] }[] } {
    return { skills: this.discover().map(({ name, description, references }) => ({
      name,
      description,
      references,
    })) };
  }

  /** The skill's main file, as text/markdown. */
  @Get(':name')
  @ApiOperation({ summary: "Fetch a skill's SKILL.md (public)" })
  serveMain(@Param('name') name: string, @Res() res: Response) {
    this.serve(name, 'SKILL.md', res);
  }

  /**
   * A reference doc inside the skill — `GET /api/skills/idp-client/references/auth.md`.
   * Express 5 / path-to-regexp 8 dropped the bare `*` param (it throws at
   * route registration), so the catch-all is the NAMED wildcard `*file` —
   * which arrives split into segments (`['references','auth.md']`), hence the
   * join. The composed path must still be an entry the listing knows about.
   */
  @Get(':name/*file')
  serveReference(@Param('name') name: string, @Param('file') file: string | string[], @Res() res: Response) {
    this.serve(name, Array.isArray(file) ? file.join('/') : file, res);
  }

  private serve(name: string, relative: string, res: Response) {
    const skill = this.discover().find((s) => s.name === name);
    if (!skill) throw new NotFoundException(`unknown skill '${name}'`);

    if (!skill.references.includes(relative) && relative !== 'SKILL.md') {
      throw new NotFoundException(`'${relative}' is not part of skill '${name}'`);
    }

    const absolute = join(SKILLS_ROOT, name, relative);
    // Belt and braces: discover() already derived every served path from a
    // directory listing, so a crafted name cannot escape the root.
    if (!absolute.startsWith(SKILLS_ROOT + '/') || !existsSync(absolute)) {
      throw new NotFoundException('skill file not found');
    }

    res.type('text/markdown; charset=utf-8').send(readFileSync(absolute, 'utf-8'));
  }

  /**
   * Read-only directory walk, done on every request: the set of skills is
   * small (a few files), dev flow edits them freely, and there is no cache
   * invalidation to get wrong in prod.
   */
  private discover(): { name: string; description: string; references: string[] }[] {
    if (!existsSync(SKILLS_ROOT)) return [];
    const skills: { name: string; description: string; references: string[] }[] = [];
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

      skills.push({ name: entry.name, description: this.frontmatterDescription(skillMd), references });
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return skills;
  }

  /** The description: line from the YAML frontmatter (first paragraphs of the body as fallback). */
  private frontmatterDescription(skillMd: string): string {
    const raw = readFileSync(skillMd, 'utf-8');
    const match = /^---\n([\s\S]*?)\n---/.exec(raw);
    if (match) {
      const desc = /^description:\s*(.+)$/m.exec(match[1]);
      if (desc) return desc[1].trim();
    }
    return raw.split('---').pop()!.split('\n').filter((l) => l.trim()).slice(0, 2).join(' ').slice(0, 200);
  }
}
