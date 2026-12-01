import { NextRequest, NextResponse } from 'next/server';
import { requireClaim } from '@/guard';

/** POST /api/employees — claim: hr.employees.update. */
export async function POST(req: NextRequest) {
  const { error } = await requireClaim('hr.employees.update');
  if (error) return error;
  const body = (await req.json().catch(() => ({}))) as { id?: string; dept?: string };
  if (!body.id || !body.dept) {
    return NextResponse.json({ error: 'id and dept required' }, { status: 400 });
  }
  return NextResponse.json({ ok: true, updated: { id: body.id, dept: body.dept } });
}
