import { describe, expect, it } from 'vitest';
import { hasClaim, isValidClaimKey } from '../src/claims.js';

describe('sdk hasClaim (mirror of the IdP matcher)', () => {
  it('matches on dot boundaries only', () => {
    expect(hasClaim(['inventory'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products.delete'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory2'], 'inventory.products.delete')).toBe(false); // NOT startsWith
    expect(hasClaim(['inventoryold'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim(['billing.invoices'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim([], 'inventory.products.delete')).toBe(false);
  });

  it('validates claim keys', () => {
    expect(isValidClaimKey('inventory.products.delete')).toBe(true);
    expect(isValidClaimKey('inventory.products')).toBe(true);
    expect(isValidClaimKey('inventory')).toBe(false); // 2–3 segments required
    expect(isValidClaimKey('inventory.products.delete.extra')).toBe(false);
    expect(isValidClaimKey('Inventory.Products')).toBe(false); // lowercase only
  });
});
