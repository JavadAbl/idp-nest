import { NextRequest, NextResponse } from 'next/server';
import { requireClaim } from '@/guard';

/** POST /api/deals/close — claim: sales.deals.close. */
export async function POST(req: NextRequest) {
  const { error } = await requireClaim('sales.deals.close');
  if (error) return error;
  const body = (await req.json().catch(() => ({}))) as { id?: string };
  if (!body.id) {
    return NextResponse.json({ error: 'id required' }, { status: 400 });
  }
  return NextResponse.json({ ok: true, closed: body.id });
}
