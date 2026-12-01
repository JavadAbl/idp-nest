import { NextResponse } from 'next/server';
import { requireClaim } from '@/guard';

/** GET /api/employees — claim: hr.employees.list (seeded catalog key). */
export async function GET() {
  const { error } = await requireClaim('hr.employees.list');
  if (error) return error;
  // dummy data — the point is the 200 vs 403, not the roster
  return NextResponse.json({
    employees: [
      { id: 'e1', name: 'Jane Doe', dept: 'Engineering' },
      { id: 'e2', name: 'Ari Silver', dept: 'People' },
      { id: 'e3', name: 'Robin Chen', dept: 'Sales' },
    ],
  });
}
