import { NextResponse } from 'next/server';
import { requireClaim } from '@/guard';

/** GET /api/deals — claim: sales.deals.list (seeded catalog key). */
export async function GET() {
  const { error } = await requireClaim('sales.deals.list');
  if (error) return error;
  // dummy data — the point is the 200 vs 403, not the pipeline
  return NextResponse.json({
    deals: [
      { id: 'd1', name: 'Acme renewal', amount: 45_000 },
      { id: 'd2', name: 'Globex expansion', amount: 120_000 },
      { id: 'd3', name: 'Initech pilot', amount: 15_000 },
    ],
  });
}
