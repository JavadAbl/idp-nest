import { NextRequest, NextResponse } from 'next/server';
import { requireClaim } from '@/guard';

/** POST /api/deals/update — claim: sales.deals.update. */
export async function POST(req: NextRequest) {
  const { error } = await requireClaim('sales.deals.update');
  if (error) return error;
  const body = (await req.json().catch(() => ({}))) as { id?: string; amount?: number };
  if (!body.id || body.amount === undefined) {
    return NextResponse.json({ error: 'id and amount required' }, { status: 400 });
  }
  return NextResponse.json({ ok: true, updated: { id: body.id, amount: body.amount } });
}
